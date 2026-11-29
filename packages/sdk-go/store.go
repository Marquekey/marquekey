package marquekey

import (
	"context"

	"marquekey.com/go/format"
)

const writeAttempts = 5

type build func(saved *savedState) (*savedState, error)

type stateStore struct {
	storage      Storage
	product      string
	identitySeed string
	saved        *savedState
	stored       *Stored
	onRebase     func() error
}

func (s *stateStore) commit(ctx context.Context, next build) error {
	for attempt := 1; ; attempt++ {
		state, err := next(s.saved)
		if err != nil || state == nil {
			return err
		}
		written, err := s.write(ctx, state)
		if err != nil || written {
			return err
		}
		if attempt == writeAttempts {
			return invalidConfig("Storage", nil)
		}
		stored, err := s.storage.Read(ctx)
		if err != nil {
			return storageFailure(err)
		}
		if err := s.rebase(stored); err != nil {
			return err
		}
	}
}

func (s *stateStore) write(ctx context.Context, next *savedState) (bool, error) {
	data, err := encodeState(next)
	if err != nil {
		return false, invalidConfig("Storage", err)
	}
	record := &Stored{Version: 1, Data: data}
	if s.stored != nil {
		record.Version = s.stored.Version + 1
	}
	if cas, ok := s.storage.(CASStorage); ok {
		swapped, err := cas.CompareAndSet(ctx, copyOf(s.stored), copyOf(record))
		if err != nil || !swapped {
			return false, storageFailure(err)
		}
	} else if err := s.storage.Write(ctx, copyOf(record)); err != nil {
		return false, storageFailure(err)
	}
	s.stored, s.saved = record, next
	return true, nil
}

func (s *stateStore) rebase(stored *Stored) error {
	s.stored = copyOf(stored)
	if stored == nil {
		return nil
	}
	saved, err := decodeState(stored.Data, s.product)
	if err != nil {
		return err
	}
	if saved.Identity.Seed != s.identitySeed {
		return invalidConfig("Storage", nil)
	}
	s.saved = saved
	return s.onRebase()
}

func storedOrCreated(ctx context.Context, storage Storage, product string) (*Stored, error) {
	stored, err := storage.Read(ctx)
	if err != nil || stored != nil {
		return stored, storageFailure(err)
	}
	created, err := newIdentity()
	if err != nil {
		return nil, invalidConfig("Storage", err)
	}
	data, err := encodeState(&savedState{
		Product:     product,
		Identity:    created,
		Memory:      memory{MaxIatBySub: map[string]int64{}},
		Revocations: map[string]format.StoredRevocation{},
	})
	if err != nil {
		return nil, invalidConfig("Storage", err)
	}
	record := &Stored{Version: 1, Data: data}
	cas, ok := storage.(CASStorage)
	if !ok {
		return record, storageFailure(storage.Write(ctx, copyOf(record)))
	}
	swapped, err := cas.CompareAndSet(ctx, nil, copyOf(record))
	if err != nil || swapped {
		return record, storageFailure(err)
	}
	winner, err := storage.Read(ctx)
	if err != nil {
		return nil, storageFailure(err)
	}
	if winner == nil {
		return nil, invalidConfig("Storage", nil)
	}
	return winner, nil
}
