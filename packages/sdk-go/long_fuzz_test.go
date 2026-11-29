package marquekey

import (
	"context"
	"encoding/binary"
	"fmt"
	"strings"
	"testing"

	"marquekey.com/go/format"
)

const (
	longFloor          = 90 * testDay
	longCertificateExp = testStart + 400*testDay
	longCertificateEnd = longCertificateExp + 30*testDay
	longCertificateMdl = 400 * testDay
	longRollback       = testDay + 300
	longStepSeconds    = int64(600)
	longMaxSteps       = 48
)

type longDocument struct {
	iat, exp, grace int64
}

func (d longDocument) graceUntil() int64 {
	return min(d.exp+d.grace, longCertificateEnd)
}

func (d longDocument) stateAt(now int64) State {
	switch {
	case now >= longCertificateEnd:
		return StateExpired
	case now < d.exp:
		return StateValid
	case now < d.graceUntil():
		return StateGrace
	}
	return StateExpired
}

func (s *fuzzServer) signLong(instance, req string, doc longDocument) (string, error) {
	s.jti++
	license, err := format.SignLicense(format.LicenseClaims{
		Iss: testIssuer, Aud: testProduct, Sub: testSub, Jti: fmt.Sprintf("doc_long%d", s.jti), Mod: format.ModeTest,
		Cnf: format.LicenseCnf{Jkt: instance}, Iat: doc.iat, Nbf: doc.iat, Exp: doc.exp, Grace: doc.grace,
		Plan: "plan_01JB7P9Z3D", Cus: "cus_01JB7R0F1Q", Features: []string{"audit"}, Limits: map[string]int64{"seats": 25},
		Src: s.url, Req: req,
	}, s.issuerKey)
	if err != nil {
		return "", err
	}
	return format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: s.certificate, Leaf: license})
}

func (s *fuzzServer) setNow(now int64) {
	s.mu.Lock()
	s.now = now
	s.mu.Unlock()
}

func longSteps(steps ...int64) []byte {
	out := make([]byte, 0, len(steps)*2)
	for _, step := range steps {
		out = binary.BigEndian.AppendUint16(out, uint16(int16(step/longStepSeconds)))
	}
	return out
}

func longInputOf(installDays uint16, lifeHours uint32, graceHours uint16) (int64, longDocument) {
	installAt := testStart + int64(installDays%200)*testDay + 60
	life := longFloor + 3600 + int64(lifeHours%(311*24))*3600
	grace := int64(graceHours%(91*24)) * 3600
	return installAt, longDocument{iat: installAt, exp: installAt + life, grace: grace}
}

func allowedStates(doc longDocument, now, mark int64) []State {
	exact := doc.stateAt(now)
	if mark > now+longRollback {
		return []State{exact, StateExpired}
	}
	return []State{exact}
}

func checkState(t *testing.T, label string, got State, allowed []State, now int64, doc longDocument, mark int64) {
	t.Helper()
	for _, state := range allowed {
		if got == state {
			return
		}
	}
	t.Fatalf("%s: %s at now %d (iat %d, exp %d, graceUntil %d, mark %d), want one of %v", label, got, now, doc.iat, doc.exp, doc.graceUntil(), mark, allowed)
}

func FuzzLongOfflineDocument(f *testing.F) {
	worldLife := uint32((200*testDay - longFloor - 3600) / 3600)
	f.Add(uint16(0), worldLife, uint16(14*24), longSteps(3600, 100*testDay, 100*testDay-2*3600, 2*3600, 14*testDay-2*3600, 2*3600))
	f.Add(uint16(10), worldLife, uint16(0), longSteps(200*testDay-60, 120, 30*testDay))
	f.Add(uint16(30), uint32(300*24), uint16(30*24), longSteps(150*testDay, -3*testDay, 3*testDay, 200*testDay))
	f.Add(uint16(150), uint32(300*24), uint16(14*24), longSteps(10*testDay))
	f.Add(uint16(199), uint32(310*24), uint16(90*24), longSteps(-20*testDay, 40*testDay, 200*testDay, 200*testDay))
	f.Add(uint16(5), uint32(1), uint16(1), longSteps(91*testDay, -2*testDay, -testDay, 3*testDay))
	f.Add(uint16(0), worldLife, uint16(14*24), longSteps(150*testDay, 150*testDay, -87*testDay))
	f.Add(uint16(0), uint32(0), uint16(0), []byte{})
	f.Fuzz(func(t *testing.T, installDays uint16, lifeHours uint32, graceHours uint16, steps []byte) {
		shared := sharedFixture(t)
		defer shared.server.setNow(testStart)
		license, storage := shared.load(t)
		defer license.Close()
		installAt, doc := longInputOf(installDays, lifeHours, graceHours)
		shared.server.setNow(installAt - 60)
		request, err := license.OfflineRequest("refresh")
		if err != nil {
			t.Fatalf("OfflineRequest(refresh) fails at %d: %v", installAt-60, err)
		}
		verified, err := format.VerifyRefreshRequest(request, format.RefreshRequestOptions{Product: testProduct, Channel: format.ChannelFile, Now: installAt - 60})
		if err != nil {
			t.Fatalf("the refresh request does not verify: %v", err)
		}
		bundle, err := shared.server.signLong(verified.JKT, verified.Fingerprint, doc)
		if err != nil {
			t.Fatal(err)
		}
		shared.server.setNow(installAt)
		installErr := license.InstallBundle(bundle)
		fits := doc.exp-doc.iat <= longCertificateMdl && doc.exp <= longCertificateExp
		switch {
		case fits && installErr != nil:
			t.Fatalf("a document of %d s that fits the certificate is refused: %v", doc.exp-doc.iat, installErr)
		case !fits && installErr == nil:
			t.Fatalf("a document of %d s past the certificate (exp %d, certificate exp %d) installs", doc.exp-doc.iat, doc.exp, longCertificateExp)
		case !fits && codeOf(installErr) == "":
			t.Fatalf("a refused document gives an error without an SDK code: %v", installErr)
		case !fits:
			doc = longDocument{iat: testStart, exp: testStart + testLife, grace: testGrace}
		}
		mark := installAt
		checkState(t, "after the install", license.State(), allowedStates(doc, installAt, mark), installAt, doc, mark)
		now := installAt
		for index := 0; index+1 < len(steps) && index/2 < longMaxSteps; index += 2 {
			now += int64(int16(binary.BigEndian.Uint16(steps[index:]))) * longStepSeconds
			shared.server.setNow(now)
			allowed := allowedStates(doc, now, mark)
			label := fmt.Sprintf("step %d", index/2)
			if err := license.Reload(context.Background()); err != nil && codeOf(err) == "" {
				t.Fatalf("%s: Reload gives an error without an SDK code: %v", label, err)
			}
			checkState(t, label+" after Reload", license.State(), allowed, now, doc, mark)
			if usable := license.Has("audit"); usable != (license.State() == StateValid || license.State() == StateGrace) {
				t.Fatalf("%s: Has(audit) is %v in %s", label, usable, license.State())
			}
			again, err := Load(context.Background(), shared.server.config(storage))
			if err != nil {
				t.Fatalf("%s: Load from storage fails: %v", label, err)
			}
			checkState(t, label+" after Load", again.State(), allowed, now, doc, mark)
			again.Close()
			mark = max(mark, min(now, doc.graceUntil()))
		}
		if strings.Contains(string(license.State()), string(StateUnlicensed)) {
			t.Fatal("the license ends unlicensed")
		}
	})
}
