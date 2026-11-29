package api

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const OpenedEvent = "cli.opened"

type Event struct {
	ID   string
	Name string
	Data string
}

type EventReader struct {
	lines  *bufio.Reader
	LastID string
	Retry  time.Duration
}

func NewEventReader(r io.Reader) *EventReader {
	return &EventReader{lines: bufio.NewReader(r)}
}

func (r *EventReader) Next() (Event, error) {
	event := Event{}
	var data []string
	for {
		line, err := r.lines.ReadString('\n')
		if err != nil && line == "" {
			return Event{}, err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			if len(data) == 0 {
				event = Event{}
				continue
			}
			event.Data = strings.Join(data, "\n")
			event.ID = r.LastID
			if event.Name == "" {
				event.Name = "message"
			}
			return event, nil
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch field {
		case "event":
			event.Name = value
		case "data":
			data = append(data, value)
		case "id":
			r.LastID = value
		case "retry":
			if milliseconds, err := strconv.Atoi(value); err == nil {
				r.Retry = time.Duration(milliseconds) * time.Millisecond
			}
		}
	}
}

func (c *Client) Stream(ctx context.Context, path string, query url.Values, lastID string, onEvent func(Event) error) (string, error) {
	headers := http.Header{}
	if lastID != "" {
		headers.Set("Last-Event-ID", lastID)
	}
	response, err := c.Do(ctx, Request{Method: http.MethodGet, Path: path, Query: query, Accept: "text/event-stream", Headers: headers})
	if err != nil {
		return lastID, err
	}
	defer response.Body.Close()
	if err := onEvent(Event{Name: OpenedEvent}); err != nil {
		return lastID, err
	}
	reader := NewEventReader(response.Body)
	reader.LastID = lastID
	for {
		event, err := reader.Next()
		if err != nil {
			if ctx.Err() != nil {
				return reader.LastID, c.networkError(ctx.Err())
			}
			return reader.LastID, err
		}
		if err := onEvent(event); err != nil {
			return reader.LastID, err
		}
	}
}
