package main

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fuzzLab struct {
	relay   *relay
	stale   string
	fresh   string
	pending string
	tokens  map[string]string
	files   map[string][]byte
}

var (
	fuzzOnce     sync.Once
	fuzzTemplate fuzzLab
)

func buildFuzzTemplate(t *testing.T) fuzzLab {
	t.Helper()
	l := newLab(t, nil)
	instance := newInstance(t)
	stale := l.activated(instance)
	l.seconds += 60
	refresh := l.refreshToken(instance)
	if status, _ := l.post("refresh", refresh); status != http.StatusOK {
		t.Fatalf("refresh %d", status)
	}
	l.export()
	l.seconds += 60
	files := map[string][]byte{}
	err := filepath.WalkDir(l.relay.store.dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		if err == nil {
			relative, _ := filepath.Rel(l.relay.store.dir, path)
			files[relative] = data
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	at := l.seconds
	return fuzzLab{
		relay:   &relay{config: l.relay.config, key: l.relay.key, now: func() time.Time { return time.Unix(at, 0) }},
		stale:   stale,
		fresh:   l.bundle(instance.jkt, l.seconds),
		pending: requestHash(refresh),
		tokens: map[string]string{
			"{A}": l.activationToken(newInstance(t)),
			"{R}": l.refreshToken(instance),
			"{D}": l.deactivationToken(instance),
		},
		files: files,
	}
}

func newFuzzLab(t *testing.T) fuzzLab {
	t.Helper()
	fuzzOnce.Do(func() { fuzzTemplate = buildFuzzTemplate(t) })
	dir := t.TempDir()
	state := &store{dir: dir}
	if err := state.prepare(time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	for name, data := range fuzzTemplate.files {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	copied := fuzzTemplate
	copied.relay = &relay{store: state, config: fuzzTemplate.relay.config, key: fuzzTemplate.relay.key, now: fuzzTemplate.relay.now}
	return copied
}

func (f fuzzLab) expand(text string) string {
	replacer := strings.NewReplacer(
		"{H}", f.pending, "{B}", f.fresh, "{O}", f.stale,
		"{A}", f.tokens["{A}"], "{R}", f.tokens["{R}"], "{D}", f.tokens["{D}"],
	)
	return replacer.Replace(text)
}

func (f fuzzLab) assertCoherent(t *testing.T) {
	t.Helper()
	records, err := f.relay.store.instances()
	if err != nil {
		t.Fatalf("the state folder does not read after the call: %v", err)
	}
	for _, record := range records {
		if record.Bundle == "" {
			continue
		}
		document, err := f.relay.verifiedBundle(record.Bundle)
		if err != nil {
			t.Fatalf("the relay keeps a bundle that does not verify: %v", err)
		}
		claims := document.License
		if claims.Sub != record.Sub || claims.Cnf.Jkt != record.Jkt || claims.Iat != record.Iat {
			t.Fatalf("the relay keeps a bundle of %s/%s/%d under %s/%s/%d", claims.Sub, claims.Cnf.Jkt, claims.Iat, record.Sub, record.Jkt, record.Iat)
		}
	}
	if _, err := f.relay.status(); err != nil {
		t.Fatalf("status fails after the call: %v", err)
	}
}

func (f fuzzLab) call(t *testing.T, route string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/instance/"+route, bytes.NewReader(body))
	f.relay.handler().ServeHTTP(recorder, request)
	return recorder
}

func resultFile(lines ...resultLine) string {
	var file strings.Builder
	for _, line := range lines {
		data, _ := json.Marshal(line)
		file.Write(data)
		file.WriteByte('\n')
	}
	return file.String()
}

func FuzzImport(f *testing.F) {
	for _, seed := range []string{
		resultFile(resultLine{RequestHash: "{H}", OK: true, Bundle: "{B}", ActivationID: testAct}),
		resultFile(resultLine{RequestHash: "{H}", OK: true, Bundle: "{O}"}),
		resultFile(resultLine{RequestHash: "{H}", OK: false, Code: "license_revoked"}),
		resultFile(resultLine{RequestHash: "{H}", OK: false, Code: codeReplayed}),
		resultFile(resultLine{RequestHash: "{H}", OK: true}),
		resultFile(resultLine{RequestHash: "{H}", OK: true, Bundle: "{B}"}, resultLine{RequestHash: "{H}", OK: true, Bundle: "{O}"}),
		resultFile(resultLine{RequestHash: "{H}", OK: true, Bundle: "{B}~"}),
		"{\"requestHash\":\"{H}\",\"ok\":true,\"bundle\":\"{B}\",\"bundle\":\"{O}\"}\n",
		"\n\n{\"requestHash\":\"{H}\"}\r\n",
		"not a batch",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, text string) {
		lab := newFuzzLab(t)
		_, _ = lab.relay.importFile(strings.NewReader(lab.expand(text)))
		lab.assertCoherent(t)
		recorder := lab.call(t, "heartbeat", mustJSON(map[string]any{"request": lab.tokens["{R}"]}))
		if recorder.Code == http.StatusInternalServerError {
			t.Fatalf("heartbeat after the import answers 500: %s", recorder.Body.String())
		}
	})
}

func mustJSON(value any) []byte {
	data, _ := json.Marshal(value)
	return data
}

var fuzzRoutes = []string{"activate", "refresh", "heartbeat", "deactivate"}

func FuzzInstanceRequest(f *testing.F) {
	for index := range fuzzRoutes {
		for _, body := range []string{
			`{"request":"{A}"}`, `{"request":"{R}"}`, `{"request":"{D}"}`,
			`{"request":"{R}","usage":{"seats":3}}`, `{"request":"{R}~"}`, `{"request":""}`,
			`{"request":"{R}","request":"{A}"}`, `[]`, `{"request":7}`, ``,
		} {
			f.Add(uint8(index), body)
		}
	}
	f.Fuzz(func(t *testing.T, route uint8, body string) {
		lab := newFuzzLab(t)
		name := fuzzRoutes[int(route)%len(fuzzRoutes)]
		recorder := lab.call(t, name, []byte(lab.expand(body)))
		if recorder.Code == http.StatusInternalServerError {
			t.Fatalf("%s answers 500: %s", name, recorder.Body.String())
		}
		var answer map[string]any
		if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
			t.Fatalf("%s answers %d with a body that is not a JSON object: %q", name, recorder.Code, recorder.Body.String())
		}
		if recorder.Code == http.StatusOK {
			if bundle, ok := answer["bundle"].(string); ok && bundle != "" {
				if _, err := lab.relay.verifiedBundle(bundle); err != nil {
					t.Fatalf("%s answers a bundle that does not verify: %v", name, err)
				}
			}
		}
		lab.assertCoherent(t)
	})
}
