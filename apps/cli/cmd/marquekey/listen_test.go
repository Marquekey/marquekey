package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type forwarded struct {
	body    string
	headers http.Header
}

func TestListenForwardsSignedDeliveriesReportsThemAndResumesWithLastEventID(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	var mu sync.Mutex
	received := []forwarded{}
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		received = append(received, forwarded{body: string(body), headers: r.Header.Clone()})
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(local.Close)
	connections := []string{}
	fake.streams["GET /v1/dev/listen"] = func(c call) string {
		mu.Lock()
		defer mu.Unlock()
		connections = append(connections, c.header.Get("Last-Event-ID"))
		if len(connections) == 1 {
			return "id: lst_1\nevent: ready\ndata: {\"sessionId\":\"lst_1\",\"secret\":\"mk_whsec_x\",\"events\":[\"license.created\"],\"resumed\":false}\n\n" +
				"id: lst_1:whd_1\nevent: delivery\ndata: {\"deliveryId\":\"whd_1\",\"type\":\"license.created\",\"synthetic\":false,\"body\":\"{\\\"id\\\":\\\"evt_1\\\"}\",\"signature\":\"t=1,v1=aa\"}\n\n"
		}
		return "id: lst_1\nevent: ready\ndata: {\"sessionId\":\"lst_1\",\"secret\":\"mk_whsec_x\",\"events\":[\"license.created\"],\"resumed\":true}\n\n" +
			"id: lst_1:whd_2\nevent: delivery\ndata: {\"deliveryId\":\"whd_2\",\"type\":\"license.created\",\"synthetic\":true,\"body\":\"{}\",\"signature\":\"t=2,v1=bb\"}\n\n" +
			"event: ended\ndata: {}\n\n"
	}
	fake.on("POST /v1/dev/listen-deliveries/whd_1/result", 200, map[string]any{"id": "whd_1"})
	run := h.run(t, terminals{}, "", "listen", "--forward-to", local.URL+"/hooks", "--events", "license.*")
	if run.errorCode(t) != "listen_session_ended" {
		t.Fatalf("exit %d: %s %s", run.code, run.stdout, run.stderr)
	}
	if query := fake.find("GET", "/v1/dev/listen")[0].query; query.Get("events") != "license.*" {
		t.Fatalf("query: %v", query)
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(connections, ",") != ",lst_1:whd_1" {
		t.Fatalf("connections sent Last-Event-ID %q", connections)
	}
	if len(received) != 2 || received[0].body != `{"id":"evt_1"}` {
		t.Fatalf("received: %+v", received)
	}
	headers := received[0].headers
	if headers.Get("Marquekey-Signature") != "t=1,v1=aa" || headers.Get("Marquekey-Event") != "license.created" || headers.Get("Marquekey-Delivery") != "whd_1" {
		t.Fatalf("headers: %v", headers)
	}
	results := fake.find("POST", "/v1/dev/listen-deliveries/whd_1/result")
	if len(results) != 1 || results[0].body["status"] != float64(204) {
		t.Fatalf("results: %+v", results)
	}
	if len(fake.find("POST", "/v1/dev/listen-deliveries/whd_2/result")) != 0 {
		t.Fatal("a synthetic delivery was reported")
	}
}

func TestListenRefusesAForwardTargetOutsideLoopback(t *testing.T) {
	_, h := newAPI(t), newHarness(t)
	run := h.run(t, terminals{}, "", "listen", "--forward-to", "http://example.com/hooks")
	if run.errorCode(t) != "invalid_flag" {
		t.Fatalf("exit %d: %s %s", run.code, run.stdout, run.stderr)
	}
}

func TestListenRotatesTheSecretFirstAndStopsOnAnAPIError(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/dev/listen/rotate-secret", 200, map[string]any{"status": true})
	fake.on("GET /v1/dev/listen", 409, map[string]any{"code": "listen_test_only", "message": "test only"})
	run := h.run(t, terminals{}, "", "listen", "--forward-to", "http://localhost:1/", "--rotate-secret")
	if run.errorCode(t) != "listen_test_only" {
		t.Fatalf("exit %d: %s %s", run.code, run.stdout, run.stderr)
	}
	if len(fake.find("POST", "/v1/dev/listen/rotate-secret")) != 1 {
		t.Fatal("the secret was not rotated")
	}
}

func TestTriggerSendsTheEventAndFailsWithoutAnOpenSession(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/dev/listen/trigger", 200, map[string]any{"sessions": 1})
	if result := h.run(t, terminals{}, "", "trigger", "license.created").result(t); result["sessions"] != float64(1) {
		t.Fatalf("result: %v", result)
	}
	if body := fake.find("POST", "/v1/dev/listen/trigger")[0].body; body["event"] != "license.created" {
		t.Fatalf("body: %v", body)
	}
	fake.on("POST /v1/dev/listen/trigger", 200, map[string]any{"sessions": 0})
	if run := h.run(t, terminals{}, "", "trigger", "license.created"); run.errorCode(t) != "listen_session_ended" {
		t.Fatalf("exit %d: %s %s", run.code, run.stdout, run.stderr)
	}
}
