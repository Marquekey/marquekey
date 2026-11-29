package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"marquekey.com/go/format"
)

const (
	exportCanonPrefix = "MK-RELAY1"
	bundleSeparator   = "~"
	bundleParts       = 4
	lineMaxBytes      = 512 << 10
	codeReplayed      = "replayed_request"
)

type exportTrailer struct {
	Relay        string `json:"relay"`
	ExportedAt   string `json:"exportedAt"`
	LastImportAt string `json:"lastImportAt,omitempty"`
	Signature    string `json:"signature"`
}

type exportedLine struct {
	Request string `json:"request"`
}

type resultLine struct {
	RequestHash  string `json:"requestHash"`
	OK           bool   `json:"ok"`
	Bundle       string `json:"bundle"`
	Code         string `json:"code"`
	ActivationID string `json:"activationId"`
}

type exportSummary struct {
	Requests int
	Expired  int
	Left     int
}

type importSummary struct {
	Bundles     int
	Stale       int
	Deactivated int
	Failed      int
	Unknown     int
	UnknownRoot int
}

type statusSummary struct {
	Pending    int
	Unexported int
	Old        []*pendingRequest
	Meta       meta
}

func exportCanon(trailer exportTrailer, lines []byte) []byte {
	sum := sha256.Sum256(lines)
	return []byte(strings.Join([]string{exportCanonPrefix, trailer.Relay, trailer.ExportedAt, trailer.LastImportAt, hex.EncodeToString(sum[:])}, "\n"))
}

func (r *relay) isExpired(pending *pendingRequest) bool {
	return r.unixNow()-pending.Iat >= r.config.RequestMaxAgeSeconds
}

func (r *relay) collectPending(all bool) ([]*pendingRequest, int, error) {
	instances, err := r.store.instances()
	if err != nil {
		return nil, 0, err
	}
	activations, err := r.store.activations()
	if err != nil {
		return nil, 0, err
	}
	expired := 0
	pending := []*pendingRequest{}
	collect := func(request *pendingRequest) {
		if all || request.ExportedAt == 0 {
			pending = append(pending, request)
		}
	}
	for _, record := range instances {
		dropped := 0
		for record.Pending != nil && r.isExpired(record.Pending) {
			dropped++
			record.Pending, record.Next = record.Next, nil
		}
		if dropped > 0 {
			expired += dropped
			record.RequestExpired = record.Pending == nil
			if err := r.store.saveInstance(record); err != nil {
				return nil, 0, err
			}
		}
		if record.Pending != nil {
			collect(record.Pending)
		}
	}
	for _, record := range activations {
		isClosed := record.Pending == nil && record.Sub == ""
		if isClosed && r.unixNow()-record.ClosedAt >= r.config.RequestMaxAgeSeconds {
			if err := r.store.dropActivation(record); err != nil {
				return nil, 0, err
			}
			continue
		}
		if record.Pending == nil {
			continue
		}
		if !r.isExpired(record.Pending) {
			collect(record.Pending)
			continue
		}
		expired++
		record.close(reasonExpired, r.unixNow())
		if err := r.store.saveActivation(record); err != nil {
			return nil, 0, err
		}
	}
	slices.SortFunc(pending, func(a, b *pendingRequest) int {
		if a.Iat != b.Iat {
			return int(a.Iat - b.Iat)
		}
		return strings.Compare(a.Hash, b.Hash)
	})
	return pending, expired, nil
}

func (r *relay) markExported(hashes map[string]bool, at int64) error {
	instances, err := r.store.instances()
	if err != nil {
		return err
	}
	for _, record := range instances {
		if record.Pending != nil && hashes[record.Pending.Hash] {
			record.Pending.ExportedAt = at
			if err := r.store.saveInstance(record); err != nil {
				return err
			}
		}
	}
	activations, err := r.store.activations()
	if err != nil {
		return err
	}
	for _, record := range activations {
		if record.Pending != nil && hashes[record.Pending.Hash] {
			record.Pending.ExportedAt = at
			if err := r.store.saveActivation(record); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *relay) signedExport(requests []*pendingRequest, lastImportAt string, at time.Time) ([]byte, error) {
	var lines bytes.Buffer
	for _, request := range requests {
		data, err := json.Marshal(exportedLine{Request: request.Token})
		if err != nil {
			return nil, err
		}
		lines.Write(data)
		lines.WriteByte('\n')
	}
	trailer := exportTrailer{Relay: r.config.RelayID, ExportedAt: r.timestamp(at), LastImportAt: lastImportAt}
	signature, err := format.Sign(r.key, format.DomainRelayBatch, exportCanon(trailer, lines.Bytes()))
	if err != nil {
		return nil, err
	}
	trailer.Signature = signature
	data, err := json.Marshal(trailer)
	if err != nil {
		return nil, err
	}
	lines.Write(data)
	lines.WriteByte('\n')
	return lines.Bytes(), nil
}

func (r *relay) export(all bool, write func([]byte) error) (exportSummary, error) {
	summary := exportSummary{}
	err := r.store.locked(func() error {
		pending, expired, err := r.collectPending(all)
		if err != nil {
			return err
		}
		summary.Expired = expired
		if len(pending) == 0 {
			return nil
		}
		chosen := pending[:min(len(pending), r.config.BatchMaxRequests)]
		summary.Requests, summary.Left = len(chosen), len(pending)-len(chosen)
		stored, err := r.store.meta()
		if err != nil {
			return err
		}
		at := r.now()
		data, err := r.signedExport(chosen, stored.LastImportAt, at)
		if err != nil {
			return err
		}
		if err := write(data); err != nil {
			return err
		}
		hashes := map[string]bool{}
		for _, request := range chosen {
			hashes[request.Hash] = true
		}
		if err := r.markExported(hashes, at.Unix()); err != nil {
			return err
		}
		stored.LastExportAt = r.timestamp(at)
		return r.store.saveMeta(stored)
	})
	return summary, err
}

func revocationOf(bundle string) string {
	parts := strings.Split(strings.TrimSpace(bundle), bundleSeparator)
	if len(parts) == bundleParts {
		return parts[bundleParts-1]
	}
	return ""
}

func (r *relay) verifiedBundle(bundle string) (*format.LicenseVerification, error) {
	return format.VerifyBundle(bundle, format.BundleOptions{Product: r.config.ProductID, Roots: r.config.Roots, Now: r.unixNow()})
}

func (r *relay) keepRevocation(bundle string) error {
	token := revocationOf(bundle)
	if token == "" {
		return nil
	}
	stored, err := r.store.revocations()
	if err != nil {
		return err
	}
	merged, err := format.VerifyRevocationList(token, format.RevocationListOptions{
		Product:     r.config.ProductID,
		Roots:       r.config.Roots,
		Mod:         r.config.DocumentMode,
		Revocations: stored,
	})
	if err != nil {
		return err
	}
	return r.store.saveRevocations(merged.Revocations)
}

type requestIndex struct {
	instances   map[string]*instanceRecord
	activations map[string]*activationRecord
}

func (r *relay) indexOfRequests() (requestIndex, error) {
	index := requestIndex{instances: map[string]*instanceRecord{}, activations: map[string]*activationRecord{}}
	instances, err := r.store.instances()
	if err != nil {
		return index, err
	}
	for _, record := range instances {
		if record.Pending != nil {
			index.instances[record.Pending.Hash] = record
		}
	}
	activations, err := r.store.activations()
	if err != nil {
		return index, err
	}
	for _, record := range activations {
		if record.Pending != nil {
			index.activations[record.Pending.Hash] = record
		}
	}
	return index, nil
}

func (r *relay) storeBundle(line resultLine, document *format.LicenseVerification) (bool, error) {
	claims := document.License
	record, err := r.store.instance(claims.Sub, claims.Cnf.Jkt)
	if err != nil {
		return false, err
	}
	if record == nil {
		record = &instanceRecord{Sub: claims.Sub, Jkt: claims.Cnf.Jkt}
	}
	isDeactivating := record.Pending != nil && record.Pending.Kind == kindDeactivation
	if isDeactivating {
		return false, nil
	}
	isNew := claims.Iat > record.Iat
	if isNew {
		record.Bundle, record.Iat, record.Reason = line.Bundle, claims.Iat, ""
	}
	record.settle(line.RequestHash)
	return isNew, r.store.saveInstance(record)
}

func isUnknownRoot(err error) bool {
	var formatErr *format.Error
	return errors.As(err, &formatErr) && formatErr.Code == format.ErrUnknownRoot
}

func (r *relay) rejectUnknownRoot(line resultLine, index requestIndex, summary *importSummary) error {
	summary.UnknownRoot++
	if activation := index.activations[line.RequestHash]; activation != nil {
		activation.close("", r.unixNow())
		return r.store.saveActivation(activation)
	}
	found := index.instances[line.RequestHash]
	if found == nil {
		return nil
	}
	record, err := r.store.instance(found.Sub, found.Jkt)
	if err != nil || record == nil {
		return err
	}
	record.settle(line.RequestHash)
	return r.store.saveInstance(record)
}

func (r *relay) applyBundle(line resultLine, index requestIndex, summary *importSummary) error {
	document, err := r.verifiedBundle(line.Bundle)
	if isUnknownRoot(err) {
		return r.rejectUnknownRoot(line, index, summary)
	}
	if err != nil {
		summary.Failed++
		return nil
	}
	if !r.config.serves(document.License.Sub) {
		summary.Failed++
		return nil
	}
	isNew, err := r.storeBundle(line, document)
	if err != nil {
		return err
	}
	if isNew {
		summary.Bundles++
	} else {
		summary.Stale++
	}
	if err := r.keepRevocation(line.Bundle); err != nil {
		return err
	}
	if activation := index.activations[line.RequestHash]; activation != nil {
		activation.Sub, activation.ActivationID, activation.Code = document.License.Sub, line.ActivationID, ""
		activation.Pending = nil
		return r.store.saveActivation(activation)
	}
	return nil
}

func (r *relay) applyFailure(line resultLine, index requestIndex, summary *importSummary) error {
	if activation := index.activations[line.RequestHash]; activation != nil {
		activation.close(line.Code, r.unixNow())
		summary.Failed++
		return r.store.saveActivation(activation)
	}
	found := index.instances[line.RequestHash]
	if found == nil {
		summary.Unknown++
		return nil
	}
	record, err := r.store.instance(found.Sub, found.Jkt)
	if err != nil || record == nil {
		return err
	}
	summary.Failed++
	if line.Code != codeReplayed {
		record.Reason = line.Code
	}
	record.settle(line.RequestHash)
	return r.store.saveInstance(record)
}

func (r *relay) applyLine(line resultLine, index requestIndex, summary *importSummary) error {
	if !line.OK {
		return r.applyFailure(line, index, summary)
	}
	if line.Bundle != "" {
		return r.applyBundle(line, index, summary)
	}
	record := index.instances[line.RequestHash]
	if record == nil || record.Pending.Kind != kindDeactivation {
		summary.Unknown++
		return nil
	}
	summary.Deactivated++
	if err := r.store.dropInstance(record); err != nil {
		return err
	}
	return r.store.dropActivationsOf(record.Sub, record.Jkt)
}

func readResultLines(input io.Reader) ([]resultLine, error) {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 0, 64<<10), lineMaxBytes)
	lines := []resultLine{}
	for scanner.Scan() {
		text := strings.TrimSpace(scanner.Text())
		if text == "" {
			continue
		}
		var line resultLine
		if err := json.Unmarshal([]byte(text), &line); err != nil || line.RequestHash == "" {
			return nil, errors.New("the file is not the answer .mkbatch of the license server")
		}
		lines = append(lines, line)
	}
	return lines, scanner.Err()
}

func (r *relay) importFile(input io.Reader) (importSummary, error) {
	summary := importSummary{}
	lines, err := readResultLines(input)
	if err != nil {
		return summary, err
	}
	err = r.store.locked(func() error {
		index, err := r.indexOfRequests()
		if err != nil {
			return err
		}
		for _, line := range lines {
			if err := r.applyLine(line, index, &summary); err != nil {
				return err
			}
		}
		stored, err := r.store.meta()
		if err != nil {
			return err
		}
		stored.LastImportAt = r.timestamp(r.now())
		stored.UnknownRootBundles = summary.UnknownRoot
		return r.store.saveMeta(stored)
	})
	return summary, err
}

func unknownRootError(count int) error {
	return fmt.Errorf("%d bundles are signed by a root this relay does not know, so it did not keep them: the vendor added or promoted a root. Download the relay config again from the license server, run `marquekey-relay configure <file>` and export again", count)
}

func (r *relay) status() (statusSummary, error) {
	summary := statusSummary{Old: []*pendingRequest{}}
	err := r.store.locked(func() error {
		stored, err := r.store.meta()
		if err != nil {
			return err
		}
		summary.Meta = stored
		instances, err := r.store.instances()
		if err != nil {
			return err
		}
		activations, err := r.store.activations()
		if err != nil {
			return err
		}
		pending := []*pendingRequest{}
		for _, record := range instances {
			for _, request := range []*pendingRequest{record.Pending, record.Next} {
				if request != nil {
					pending = append(pending, request)
				}
			}
		}
		for _, record := range activations {
			if record.Pending != nil {
				pending = append(pending, record.Pending)
			}
		}
		now := r.unixNow()
		for _, request := range pending {
			summary.Pending++
			if request.ExportedAt == 0 {
				summary.Unexported++
			}
			if now-request.Iat > r.config.WarnSeconds {
				summary.Old = append(summary.Old, request)
			}
		}
		return nil
	})
	return summary, err
}

func runExport(parsed options, stdout, stderr io.Writer) error {
	opened, err := openRelay(parsed)
	if err != nil {
		return err
	}
	write := func(data []byte) error {
		if parsed.argument == "" {
			_, err := stdout.Write(data)
			return err
		}
		return os.WriteFile(parsed.argument, data, 0o600)
	}
	summary, err := opened.export(parsed.all, write)
	if err != nil {
		return err
	}
	fmt.Fprintf(stderr, "exported %d requests, %d expired were dropped, %d left for the next export\n", summary.Requests, summary.Expired, summary.Left)
	return nil
}

func runImport(parsed options, stdout io.Writer) error {
	if parsed.argument == "" {
		return errors.New("the answer file is required")
	}
	opened, err := openRelay(parsed)
	if err != nil {
		return err
	}
	file, err := os.Open(parsed.argument)
	if err != nil {
		return err
	}
	defer file.Close()
	summary, err := opened.importFile(file)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "imported %d new bundles, %d older ones ignored, %d deactivations, %d failed, %d unknown\n",
		summary.Bundles, summary.Stale, summary.Deactivated, summary.Failed, summary.Unknown)
	if summary.UnknownRoot > 0 {
		return unknownRootError(summary.UnknownRoot)
	}
	return nil
}

func runStatus(parsed options, stdout io.Writer) error {
	opened, err := openRelay(parsed)
	if err != nil {
		return err
	}
	summary, err := opened.status()
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "relay %s\npending %d (%d not exported)\nlast export %s\nlast import %s\n",
		opened.config.RelayID, summary.Pending, summary.Unexported, orNever(summary.Meta.LastExportAt), orNever(summary.Meta.LastImportAt))
	if summary.Meta.UnknownRootBundles > 0 {
		fmt.Fprintf(stdout, "error: %v\n", unknownRootError(summary.Meta.UnknownRootBundles))
	}
	for _, request := range summary.Old {
		age := time.Duration(opened.unixNow()-request.Iat) * time.Second
		fmt.Fprintf(stdout, "warning: %s request %s is %s old and expires soon\n", request.Kind, request.Hash[:12], age)
	}
	return nil
}

func orNever(text string) string {
	if text == "" {
		return "never"
	}
	return text
}
