package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"syscall"

	"marquekey.com/go/format"
)

const (
	instancesFolder   = "instances"
	activationsFolder = "activations"
	queuedFolder      = "queued"
	keyFile           = "relay.key"
	configFile        = "config.json"
	metaFile          = "meta.json"
	revocationsFile   = "revocations.json"
	lockFile          = "lock"
)

type pendingRequest struct {
	Token      string `json:"token"`
	Kind       string `json:"kind"`
	Iat        int64  `json:"iat"`
	Hash       string `json:"hash"`
	ExportedAt int64  `json:"exportedAt,omitempty"`
}

type instanceRecord struct {
	Sub            string          `json:"sub"`
	Jkt            string          `json:"jkt"`
	Bundle         string          `json:"bundle,omitempty"`
	Iat            int64           `json:"iat"`
	DeliveredIat   int64           `json:"deliveredIat,omitempty"`
	Reason         string          `json:"reason,omitempty"`
	RequestExpired bool            `json:"requestExpired,omitempty"`
	Pending        *pendingRequest `json:"pending,omitempty"`
	Next           *pendingRequest `json:"next,omitempty"`
}

func (record *instanceRecord) queue(request *pendingRequest) {
	isAwaited := record.Pending != nil && record.Pending.ExportedAt != 0 && record.Pending.Kind == kindRefresh
	if isAwaited && request.Kind == kindRefresh {
		record.Next = request
		return
	}
	record.Pending, record.Next = request, nil
}

func (record *instanceRecord) settle(hash string) {
	if record.Pending != nil && record.Pending.Hash == hash {
		record.Pending, record.Next = record.Next, nil
	}
}

type activationRecord struct {
	Jkt          string          `json:"jkt"`
	Credential   string          `json:"credential"`
	Sub          string          `json:"sub,omitempty"`
	ActivationID string          `json:"activationId,omitempty"`
	Code         string          `json:"code,omitempty"`
	ClosedAt     int64           `json:"closedAt,omitempty"`
	Pending      *pendingRequest `json:"pending,omitempty"`
}

func (record *activationRecord) close(code string, at int64) {
	record.Pending, record.Code, record.ClosedAt = nil, code, at
}

type meta struct {
	LastExportAt       string `json:"lastExportAt,omitempty"`
	LastImportAt       string `json:"lastImportAt,omitempty"`
	UnknownRootBundles int    `json:"unknownRootBundles,omitempty"`
}

type store struct {
	dir string
	mu  sync.Mutex
}

func (s *store) path(names ...string) string {
	return filepath.Join(append([]string{s.dir}, names...)...)
}

func (s *store) configPath() string {
	return s.path(configFile)
}

func (s *store) prepare(now int64) error {
	for _, folder := range []string{instancesFolder, activationsFolder, queuedFolder} {
		if err := os.MkdirAll(s.path(folder), 0o700); err != nil {
			return err
		}
	}
	activations, err := s.activations()
	if err != nil {
		return err
	}
	for _, record := range activations {
		if record.Pending == nil && record.Sub == "" && record.ClosedAt == 0 {
			record.ClosedAt = now
			if err := s.writeJSON(s.activationPath(record.Jkt, record.Credential), record); err != nil {
				return err
			}
		}
		if err := s.markQueued(record); err != nil {
			return err
		}
	}
	return nil
}

func (s *store) locked(work func() error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := os.OpenFile(s.path(lockFile), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer file.Close()
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
	return work()
}

func (s *store) writeBytes(path string, data []byte) error {
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		return err
	}
	temporary := path + "." + hex.EncodeToString(suffix) + ".tmp"
	file, err := os.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer os.Remove(temporary)
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if closed := file.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return err
	}
	return os.Rename(temporary, path)
}

func (s *store) writeJSON(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.writeBytes(path, data)
}

func readJSON[T any](path string) (*T, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var value T
	if err := json.Unmarshal(data, &value); err != nil {
		return nil, fmt.Errorf("%s is not valid: %w", path, err)
	}
	return &value, nil
}

func (s *store) readKey() (ed25519.PrivateKey, error) {
	text, err := os.ReadFile(s.path(keyFile))
	if err != nil {
		return nil, err
	}
	seed, err := base64.RawURLEncoding.DecodeString(string(text))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("the relay key is not valid")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

func (s *store) writeKey(key ed25519.PrivateKey) error {
	return s.writeBytes(s.path(keyFile), []byte(base64.RawURLEncoding.EncodeToString(key.Seed())))
}

func (s *store) readConfig() (config, error) {
	stored, err := readJSON[config](s.configPath())
	if err != nil {
		return config{}, err
	}
	if stored == nil {
		return config{}, errors.New("the relay is not configured: run configure with the file of GET /v1/relays/{id}/config")
	}
	return *stored, stored.validate()
}

func recordName(parts ...string) string {
	hash := sha256.New()
	for _, part := range parts {
		hash.Write([]byte(part))
		hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil)) + ".json"
}

func (s *store) instancePath(sub, jkt string) string {
	return s.path(instancesFolder, recordName(sub, jkt))
}

func (s *store) activationPath(jkt, credential string) string {
	return s.path(activationsFolder, recordName(jkt, credential))
}

func (s *store) instance(sub, jkt string) (*instanceRecord, error) {
	return readJSON[instanceRecord](s.instancePath(sub, jkt))
}

func (s *store) activation(jkt, credential string) (*activationRecord, error) {
	return readJSON[activationRecord](s.activationPath(jkt, credential))
}

func (s *store) saveInstance(record *instanceRecord) error {
	return s.writeJSON(s.instancePath(record.Sub, record.Jkt), record)
}

func (s *store) queuedPath(record *activationRecord) string {
	return s.path(queuedFolder, recordName(record.Jkt, record.Credential))
}

func (s *store) markQueued(record *activationRecord) error {
	if record.Pending == nil || record.Sub != "" {
		return removeIfPresent(s.queuedPath(record))
	}
	marker, err := os.OpenFile(s.queuedPath(record), os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	return marker.Close()
}

func removeIfPresent(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s *store) saveActivation(record *activationRecord) error {
	if err := s.writeJSON(s.activationPath(record.Jkt, record.Credential), record); err != nil {
		return err
	}
	return s.markQueued(record)
}

func (s *store) dropInstance(record *instanceRecord) error {
	return os.Remove(s.instancePath(record.Sub, record.Jkt))
}

func (s *store) dropActivation(record *activationRecord) error {
	if err := removeIfPresent(s.queuedPath(record)); err != nil {
		return err
	}
	return os.Remove(s.activationPath(record.Jkt, record.Credential))
}

func (s *store) dropActivationsOf(sub, jkt string) error {
	activations, err := s.activations()
	if err != nil {
		return err
	}
	for _, record := range activations {
		if record.Sub == sub && record.Jkt == jkt {
			if err := s.dropActivation(record); err != nil {
				return err
			}
		}
	}
	return nil
}

func allIn[T any](s *store, folder string) ([]*T, error) {
	entries, err := os.ReadDir(s.path(folder))
	if err != nil {
		return nil, err
	}
	records := make([]*T, 0, len(entries))
	for _, entry := range entries {
		if filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		record, err := readJSON[T](s.path(folder, entry.Name()))
		if err != nil {
			return nil, err
		}
		if record != nil {
			records = append(records, record)
		}
	}
	return records, nil
}

func (s *store) instances() ([]*instanceRecord, error) {
	return allIn[instanceRecord](s, instancesFolder)
}

func (s *store) activations() ([]*activationRecord, error) {
	return allIn[activationRecord](s, activationsFolder)
}

func (s *store) instanceCount() (int, error) {
	instances, err := os.ReadDir(s.path(instancesFolder))
	if err != nil {
		return 0, err
	}
	queued, err := os.ReadDir(s.path(queuedFolder))
	if err != nil {
		return 0, err
	}
	count := len(instances)
	for _, entry := range queued {
		if filepath.Ext(entry.Name()) == ".json" {
			count++
		}
	}
	return count, nil
}

func (s *store) meta() (meta, error) {
	stored, err := readJSON[meta](s.path(metaFile))
	if err != nil || stored == nil {
		return meta{}, err
	}
	return *stored, nil
}

func (s *store) saveMeta(value meta) error {
	return s.writeJSON(s.path(metaFile), value)
}

func (s *store) revocations() (map[string]format.StoredRevocation, error) {
	stored, err := readJSON[map[string]format.StoredRevocation](s.path(revocationsFile))
	if err != nil || stored == nil {
		return map[string]format.StoredRevocation{}, err
	}
	return *stored, nil
}

func (s *store) saveRevocations(value map[string]format.StoredRevocation) error {
	return s.writeJSON(s.path(revocationsFile), value)
}
