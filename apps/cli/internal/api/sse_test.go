package api

import (
	"io"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

func TestEventsSplitAcrossReadsCommentsAndReconnectionFields(t *testing.T) {
	stream := ": keep-alive\n\nid: 1\nevent: log\ndata: {\"a\":\ndata: 1}\n\nretry: 2500\nid: 2\ndata: second\r\n\r\n: comment\n\n"
	reader := NewEventReader(iotest.OneByteReader(strings.NewReader(stream)))
	first, err := reader.Next()
	if err != nil || first.Name != "log" || first.Data != "{\"a\":\n1}" || first.ID != "1" {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := reader.Next()
	if err != nil || second.Name != "message" || second.Data != "second" || second.ID != "2" {
		t.Fatalf("second = %+v, %v", second, err)
	}
	if reader.Retry != 2500*time.Millisecond || reader.LastID != "2" {
		t.Fatalf("retry %v, last id %q", reader.Retry, reader.LastID)
	}
	if _, err := reader.Next(); err != io.EOF {
		t.Fatalf("end = %v", err)
	}
}
