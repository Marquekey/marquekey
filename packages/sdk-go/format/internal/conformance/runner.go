package conformance

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const DefaultTimeout = 2 * time.Second

type Command struct {
	Path string
	Args []string
}

type Vector struct {
	ID       string
	Category string
	Build    string
	value    *jsObject
	idValue  any
}

type Status string

const (
	StatusPassed  Status = "passed"
	StatusFailed  Status = "failed"
	StatusTimeout Status = "timeout"
	StatusSkipped Status = "skipped"
)

type FieldDiff struct {
	Field    string
	Expected string
	Actual   string
}

type VectorResult struct {
	ID       string
	Category string
	Status   Status
	Diffs    []FieldDiff
}

type Report struct {
	Total    int
	Passed   int
	Failed   int
	TimedOut int
	Skipped  int
	Results  []VectorResult
}

type Options struct {
	Vectors         []Vector
	Verifier        Command
	DevRootVerifier *Command
	Timeout         time.Duration
}

func LoadVectors(directory string) ([]Vector, error) {
	return LoadVectorsFS(os.DirFS(directory))
}

func LoadVectorsFS(fsys fs.FS) ([]Vector, error) {
	indexBytes, err := fs.ReadFile(fsys, "index.json")
	if err != nil {
		return nil, err
	}
	index, err := parseJS(indexBytes)
	if err != nil {
		return nil, err
	}
	entries, _ := fieldOf(index, "vectors").([]any)
	vectors := make([]Vector, 0, len(entries))
	for _, entry := range entries {
		file, ok := fieldOf(entry, "file").(jsString)
		if !ok {
			return nil, errors.New("conformance: index entry without file")
		}
		data, err := fs.ReadFile(fsys, string(file.utf8()))
		if err != nil {
			return nil, err
		}
		parsed, err := parseJS(data)
		if err != nil {
			return nil, err
		}
		object, ok := parsed.(*jsObject)
		if !ok {
			return nil, errors.New("conformance: vector is not an object")
		}
		vector := Vector{value: object, idValue: fieldOf(object, "id")}
		if id, ok := vector.idValue.(jsString); ok {
			vector.ID = string(id.utf8())
		}
		if category, ok := fieldOf(entry, "category").(jsString); ok {
			vector.Category = string(category.utf8())
		}
		if build, ok := fieldOf(object, "build").(jsString); ok {
			vector.Build = string(build.utf8())
		}
		vectors = append(vectors, vector)
	}
	return vectors, nil
}

func fieldOf(value any, key string) any {
	object, ok := value.(*jsObject)
	if !ok {
		return jsUndefined{}
	}
	if found, ok := object.get(key); ok {
		return found
	}
	return jsUndefined{}
}

func (v Vector) requestLine() string {
	line := &jsObject{}
	for _, key := range []string{"id", "kind", "input"} {
		if value := fieldOf(v.value, key); value != (jsUndefined{}) {
			line.set(newJSString(key), value)
		}
	}
	return lineSeparators.Replace(stringify(line))
}

func compareBytes(a, b jsString) int {
	return bytes.Compare(a.utf8(), b.utf8())
}

func diffOutcome(expected any, outcome *jsObject) []FieldDiff {
	expectedObject, _ := expected.(*jsObject)
	if expectedObject == nil {
		expectedObject = &jsObject{}
	}
	var fields []jsString
	add := func(key jsString) {
		if !slices.ContainsFunc(fields, key.equal) {
			fields = append(fields, key)
		}
	}
	for _, key := range expectedObject.keys {
		add(key)
	}
	id := newJSString("id")
	for _, key := range outcome.keys {
		if !key.equal(id) {
			add(key)
		}
	}
	slices.SortStableFunc(fields, compareBytes)
	var diffs []FieldDiff
	for _, field := range fields {
		want, inExpected := lookup(expectedObject, field)
		got, inOutcome := lookup(outcome, field)
		if inExpected != inOutcome || stringify(canonical(want)) != stringify(canonical(got)) {
			diffs = append(diffs, FieldDiff{Field: string(field.utf8()), Expected: stringify(want), Actual: stringify(got)})
		}
	}
	return diffs
}

func lookup(object *jsObject, key jsString) (any, bool) {
	for i, candidate := range object.keys {
		if candidate.equal(key) {
			return object.values[i], true
		}
	}
	return jsUndefined{}, false
}

type reply struct {
	line    []byte
	timeout bool
	exited  bool
}

type process struct {
	mu     sync.Mutex
	lines  [][]byte
	closed bool
	notify chan struct{}
	cmd    *exec.Cmd
	stdin  io.WriteCloser
}

func (p *process) push(line []byte, closed bool) {
	p.mu.Lock()
	if line != nil {
		p.lines = append(p.lines, line)
	}
	p.closed = p.closed || closed
	p.mu.Unlock()
	select {
	case p.notify <- struct{}{}:
	default:
	}
}

func (p *process) next() ([]byte, bool, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.lines) > 0 {
		line := p.lines[0]
		p.lines = p.lines[1:]
		return line, true, p.closed
	}
	return nil, false, p.closed
}

const replyLineMaxBytes = 1 << 20

var overlongLine = []byte{0}

func readLines(source io.Reader, emit func([]byte)) {
	buffer := make([]byte, 64*1024)
	var current []byte
	sawReturn := false
	overlong := false
	end := func() {
		if overlong {
			emit(overlongLine)
		} else {
			emit(current)
		}
		current = nil
		overlong = false
	}
	for {
		n, err := source.Read(buffer)
		for _, c := range buffer[:n] {
			switch {
			case c == '\n' && sawReturn:
				sawReturn = false
			case c == '\n' || c == '\r':
				end()
				sawReturn = c == '\r'
			default:
				sawReturn = false
				current = append(current, c)
				switch {
				case isUnicodeLineEnding(current):
					current = current[:len(current)-3]
					end()
				case overlong && len(current) > 2:
					current = current[len(current)-2:]
				case len(current) > replyLineMaxBytes:
					current = current[len(current)-2:]
					overlong = true
				}
			}
		}
		if err != nil {
			if len(current) > 0 {
				end()
			}
			return
		}
	}
}

func isUnicodeLineEnding(line []byte) bool {
	n := len(line)
	return n >= 3 && line[n-3] == 0xe2 && line[n-2] == 0x80 && (line[n-1] == 0xa8 || line[n-1] == 0xa9)
}

func startProcess(command Command) *process {
	p := &process{notify: make(chan struct{}, 1)}
	cmd := exec.Command(command.Path, command.Args...)
	stdin, errIn := cmd.StdinPipe()
	stdout, errOut := cmd.StdoutPipe()
	if errIn != nil || errOut != nil || cmd.Start() != nil {
		p.push(nil, true)
		return p
	}
	p.cmd, p.stdin = cmd, stdin
	go func() {
		readLines(stdout, func(line []byte) {
			p.push(append([]byte{}, line...), false)
		})
		_ = cmd.Wait()
		p.push(nil, true)
	}()
	return p
}

func (p *process) send(line string) {
	if p.stdin == nil {
		return
	}
	go func() {
		_, _ = io.WriteString(p.stdin, line+"\n")
	}()
}

func (p *process) kill() {
	if p.cmd != nil && p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
	}
}

func (p *process) close() {
	if p.stdin != nil {
		_ = p.stdin.Close()
	}
	p.kill()
}

type session struct {
	command Command
	current *process
}

func (s *session) exchange(line string, timeout time.Duration) reply {
	if s.current == nil || s.current.isClosed() {
		s.current = startProcess(s.command)
	}
	current := s.current
	current.send(line)
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		next, ok, closed := current.next()
		if ok {
			return reply{line: next}
		}
		if closed {
			return reply{exited: true}
		}
		select {
		case <-current.notify:
		case <-timer.C:
			s.restart()
			return reply{timeout: true}
		}
	}
}

func (p *process) isClosed() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closed
}

func (s *session) restart() {
	if s.current != nil {
		s.current.kill()
		s.current = nil
	}
}

func (s *session) close() {
	if s.current != nil {
		s.current.close()
		s.current = nil
	}
}

func judge(vector Vector, answer reply) VectorResult {
	failed := VectorResult{ID: vector.ID, Category: vector.Category, Status: StatusFailed}
	switch {
	case answer.timeout:
		return VectorResult{ID: vector.ID, Category: vector.Category, Status: StatusTimeout}
	case answer.exited:
		return failed
	}
	parsed, err := parseJS(answer.line)
	if err != nil {
		return failed
	}
	outcome, ok := parsed.(*jsObject)
	if !ok {
		return failed
	}
	id, _ := lookup(outcome, newJSString("id"))
	if !strictEqual(id, vector.idValue) {
		return failed
	}
	diffs := diffOutcome(fieldOf(vector.value, "expected"), outcome)
	if len(diffs) == 0 {
		return VectorResult{ID: vector.ID, Category: vector.Category, Status: StatusPassed}
	}
	return VectorResult{ID: vector.ID, Category: vector.Category, Status: StatusFailed, Diffs: diffs}
}

func Run(options Options) Report {
	timeout := options.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	standard := &session{command: options.Verifier}
	var devRoot *session
	if options.DevRootVerifier != nil {
		devRoot = &session{command: *options.DevRootVerifier}
	}
	defer standard.close()
	report := Report{}
	for _, vector := range options.Vectors {
		target := standard
		if vector.Build == "dev-root" {
			target = devRoot
		}
		if target == nil {
			report.Results = append(report.Results, VectorResult{ID: vector.ID, Category: vector.Category, Status: StatusSkipped})
			continue
		}
		result := judge(vector, target.exchange(vector.requestLine(), timeout))
		if result.Status == StatusFailed && len(result.Diffs) == 0 {
			target.restart()
		}
		report.Results = append(report.Results, result)
	}
	if devRoot != nil {
		devRoot.close()
	}
	for _, result := range report.Results {
		switch result.Status {
		case StatusPassed:
			report.Passed++
		case StatusFailed:
			report.Failed++
		case StatusTimeout:
			report.TimedOut++
		case StatusSkipped:
			report.Skipped++
		}
	}
	report.Total = len(report.Results)
	return report
}

func FormatReport(report Report) string {
	labels := map[Status]string{StatusFailed: "FAIL", StatusTimeout: "TIMEOUT", StatusSkipped: "SKIP"}
	var lines []string
	for _, result := range report.Results {
		if result.Status == StatusPassed {
			continue
		}
		lines = append(lines, labels[result.Status]+" "+result.ID)
		for _, diff := range result.Diffs {
			lines = append(lines, "  "+diff.Field+": expected "+diff.Expected+", got "+diff.Actual)
		}
	}
	lines = append(lines, "passed "+strconv.Itoa(report.Passed)+"/"+strconv.Itoa(report.Total)+
		", failed "+strconv.Itoa(report.Failed)+", timed out "+strconv.Itoa(report.TimedOut)+
		", skipped "+strconv.Itoa(report.Skipped))
	return strings.Join(lines, "\n")
}
