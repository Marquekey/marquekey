package marquekey

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
)

const (
	storageFileName = "license.json"
	defaultDir      = ".marquekey"
)

type Stored struct {
	Version int
	Data    string
}

type Storage interface {
	Read(ctx context.Context) (*Stored, error)
	Write(ctx context.Context, next *Stored) error
}

type CASStorage interface {
	Storage
	CompareAndSet(ctx context.Context, prev, next *Stored) (bool, error)
}

type SubscribingStorage interface {
	CASStorage
	Subscribe(onChange func()) (cancel func())
}

type storedFile struct {
	Version *int    `json:"version"`
	Data    *string `json:"data"`
}

func isSameRecord(a, b *Stored) bool {
	return a == b || a != nil && b != nil && a.Version == b.Version && a.Data == b.Data
}

func copyOf(record *Stored) *Stored {
	if record == nil {
		return nil
	}
	copied := *record
	return &copied
}

type memoryStorage struct {
	mu        sync.Mutex
	current   *Stored
	listeners map[int]func()
	next      int
}

func MemoryStorage() Storage {
	return &memoryStorage{}
}

func (m *memoryStorage) Read(ctx context.Context) (*Stored, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return copyOf(m.current), nil
}

func (m *memoryStorage) Write(ctx context.Context, next *Stored) error {
	if next == nil {
		return invalidConfig("Storage", nil)
	}
	m.mu.Lock()
	m.current = copyOf(next)
	listeners := m.listenersLocked()
	m.mu.Unlock()
	notifyAll(listeners)
	return nil
}

func (m *memoryStorage) CompareAndSet(ctx context.Context, prev, next *Stored) (bool, error) {
	if next == nil {
		return false, invalidConfig("Storage", nil)
	}
	m.mu.Lock()
	if !isSameRecord(prev, m.current) {
		m.mu.Unlock()
		return false, nil
	}
	m.current = copyOf(next)
	listeners := m.listenersLocked()
	m.mu.Unlock()
	notifyAll(listeners)
	return true, nil
}

func (m *memoryStorage) Subscribe(onChange func()) (cancel func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.listeners == nil {
		m.listeners = map[int]func(){}
	}
	id := m.next
	m.next++
	m.listeners[id] = onChange
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(m.listeners, id)
	}
}

func (m *memoryStorage) listenersLocked() []func() {
	listeners := make([]func(), 0, len(m.listeners))
	for _, listener := range m.listeners {
		listeners = append(listeners, listener)
	}
	return listeners
}

func notifyAll(listeners []func()) {
	for _, listener := range listeners {
		listener()
	}
}

type fileStorage struct {
	dir string
	err error
}

func FileStorage(dir string) Storage {
	if dir == "" {
		return &fileStorage{err: invalidConfig("Storage", nil)}
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return &fileStorage{err: invalidConfig("Storage", err)}
	}
	return &fileStorage{dir: absolute}
}

func (f *fileStorage) path() string {
	return filepath.Join(f.dir, storageFileName)
}

func (f *fileStorage) Read(ctx context.Context) (*Stored, error) {
	if f.err != nil {
		return nil, f.err
	}
	data, err := os.ReadFile(f.path())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var file storedFile
	if err := json.Unmarshal(data, &file); err != nil || file.Version == nil || file.Data == nil {
		return nil, invalidConfig("Storage", err)
	}
	return &Stored{Version: *file.Version, Data: *file.Data}, nil
}

func (f *fileStorage) Write(ctx context.Context, next *Stored) error {
	if f.err != nil {
		return f.err
	}
	if next == nil {
		return invalidConfig("Storage", nil)
	}
	data, err := json.Marshal(storedFile{Version: &next.Version, Data: &next.Data})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(f.dir, 0o700); err != nil {
		return err
	}
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		return err
	}
	temporary := f.path() + "." + hex.EncodeToString(suffix) + ".tmp"
	file, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(temporary, f.path())
	}
	if err != nil {
		_ = os.Remove(temporary)
		return err
	}
	syncDirectory(f.dir)
	return nil
}

func syncDirectory(dir string) {
	handle, err := os.Open(dir)
	if err != nil {
		return
	}
	_ = handle.Sync()
	_ = handle.Close()
}
