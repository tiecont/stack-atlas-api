import type { ExecutionLimitsV1 } from '../../contracts/execution-contract-v1';
import type { ExerciseDefinition } from '../types/exercises.types';
import { V3_EXERCISE_CATALOG } from './exercises.catalog.v3';

const BASE_GO_MOD = 'module stackatlas.local/practice\n\ngo 1.24\n';

const DEFAULT_LIMITS: ExecutionLimitsV1 = {
  timeout_ms: 10_000,
  memory_mb: 256,
  cpu_millicores: 1_000,
  pids_limit: 64,
  max_output_bytes: 65_536,
};

function goExercise(params: {
  exerciseId: string;
  exerciseVersion?: string;
  title: string;
  track: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  starterCode: string;
  visibleTest: string;
  hiddenTest: string;
  goMod?: string;
  limits?: ExecutionLimitsV1;
}): ExerciseDefinition {
  return {
    exerciseId: params.exerciseId,
    exerciseVersion: params.exerciseVersion ?? 'v1',
    title: params.title,
    track: params.track,
    difficulty: params.difficulty,
    estimatedMinutes: params.estimatedMinutes,
    summary: params.summary,
    instructions: params.instructions,
    hints: params.hints,
    runtime: 'go',
    graderMode: 'go_test',
    entryPackage: '.',
    starterFiles: [
      { path: 'go.mod', content: params.goMod ?? BASE_GO_MOD },
      { path: 'solution.go', content: params.starterCode },
    ],
    visibleTestFiles: [
      { path: 'solution_test.go', content: params.visibleTest },
    ],
    hiddenTestFiles: [
      { path: 'hidden_edge_test.go', content: params.hiddenTest },
    ],
    limits: params.limits ?? { ...DEFAULT_LIMITS },
  };
}

/** Server-authoritative catalog of 52 multi-runtime exercises (24 Go + 8 Python + 10 JS + 10 SQL). */
export const SERVER_EXERCISE_CATALOG: readonly ExerciseDefinition[] = [
  goExercise({
    exerciseId: 'go-basics-sum',
    title: 'Slice Sum',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 5,
    summary:
      'Implement Sum(values []int) int without panicking on empty or nil slices.',
    instructions:
      'Complete Sum in solution.go so it returns the arithmetic sum of all integers in values and returns 0 when values is empty or nil.',
    hints: [
      'A `for _, v := range values` loop in Go safely performs zero iterations for both `nil` and empty slices.',
      'Initialize an accumulator `total := 0` before iterating so empty inputs return `0` without special cases.',
    ],
    starterCode: `package practice

// Sum returns the sum of all integers in values.
func Sum(values []int) int {
\t// TODO: iterate over values and return the arithmetic sum (0 for nil/empty).
\treturn 0
}
`,
    visibleTest: `package practice

import "testing"

func TestSum(t *testing.T) {
\tcases := []struct {
\t\tname   string
\t\tvalues []int
\t\twant   int
\t}{
\t\t{name: "nil slice", values: nil, want: 0},
\t\t{name: "empty slice", values: []int{}, want: 0},
\t\t{name: "positive and negative", values: []int{3, -1, 8}, want: 10},
\t}
\tfor _, tc := range cases {
\t\tt.Run(tc.name, func(t *testing.T) {
\t\t\tif got := Sum(tc.values); got != tc.want {
\t\t\t\tt.Fatalf("Sum(%v) = %d, want %d", tc.values, got, tc.want)
\t\t\t}
\t\t})
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestSumHiddenEdgeCases(t *testing.T) {
\tif got := Sum([]int{-100, -200, 300}); got != 0 {
\t\tt.Fatalf("Sum(cancelling) = %d, want 0", got)
\t}
\tlarge := make([]int, 1000)
\tfor i := range large {
\t\tlarge[i] = i + 1
\t}
\tif got := Sum(large); got != 500500 {
\t\tt.Fatalf("Sum(1..1000) = %d, want 500500", got)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-basics-word-count',
    title: 'Word Frequency Map',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 8,
    summary: 'Count whitespace-separated tokens into a Go map safely.',
    instructions:
      'Complete CountWords in solution.go to return a non-nil map of whitespace-separated words using strings.Fields.',
    hints: [
      'Always allocate maps with `make(map[string]int)` before writing keys to avoid nil-map panics.',
      '`strings.Fields(input)` splits on arbitrary runs of Unicode whitespace and returns an empty slice for blank strings.',
    ],
    starterCode: `package practice

import "strings"

// CountWords counts whitespace-separated tokens in input.
func CountWords(input string) map[string]int {
\t_ = strings.Fields
\t// TODO: allocate a map and count each token produced by strings.Fields(input).
\treturn make(map[string]int)
}
`,
    visibleTest: `package practice

import (
\t"reflect"
\t"testing"
)

func TestCountWords(t *testing.T) {
\tgot := CountWords("go test go run")
\twant := map[string]int{"go": 2, "test": 1, "run": 1}
\tif !reflect.DeepEqual(got, want) {
\t\tt.Fatalf("CountWords() = %v, want %v", got, want)
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestCountWordsHiddenEdgeCases(t *testing.T) {
\tempty := CountWords("   \\t\\n  ")
\tif empty == nil || len(empty) != 0 {
\t\tt.Fatalf("expected non-nil empty map, got %#v", empty)
\t}
\tmulti := CountWords("api\\tapi\\nkafka   api")
\tif multi["api"] != 3 || multi["kafka"] != 1 {
\t\tt.Fatalf("unexpected counts: %#v", multi)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-basics-reverse-words',
    title: 'Reverse Words',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 8,
    summary: 'Normalize whitespace and reverse word ordering cleanly.',
    instructions:
      'Implement ReverseWords(input string) string so it splits input on whitespace, reverses the word order, and joins them with single spaces.',
    hints: [
      'Use `strings.Fields(input)` to ignore leading, trailing, and repeated spaces.',
      'Swap words in place using two indices `left` and `right`, then return `strings.Join(words, " ")`.',
    ],
    starterCode: `package practice

import "strings"

// ReverseWords returns words in reverse order separated by single spaces.
func ReverseWords(input string) string {
\twords := strings.Fields(input)
\t// TODO: reverse words in place and join with single spaces.
\treturn strings.Join(words, " ")
}
`,
    visibleTest: `package practice

import "testing"

func TestReverseWords(t *testing.T) {
\tcases := []struct {
\t\tname, input, want string
\t}{
\t\t{name: "empty", input: "   ", want: ""},
\t\t{name: "single", input: "golang", want: "golang"},
\t\t{name: "extra whitespace", input: "  build   systems   in go ", want: "go in systems build"},
\t}
\tfor _, tc := range cases {
\t\tif got := ReverseWords(tc.input); got != tc.want {
\t\t\tt.Fatalf("ReverseWords(%q) = %q, want %q", tc.input, got, tc.want)
\t\t}
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestReverseWordsHidden(t *testing.T) {
\tif got := ReverseWords("one\\ttwo\\nthree four"); got != "four three two one" {
\t\tt.Fatalf("got %q, want %q", got, "four three two one")
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-basics-dedupe',
    title: 'Deduplicate Preserve Order',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 10,
    summary: 'Generic slice deduplication preserving first-seen order.',
    instructions:
      'Implement Unique[T comparable](items []T) []T to return a new slice containing only the first occurrence of each element in its original order.',
    hints: [
      'Use a `seen := make(map[T]struct{}, len(items))` set to track previously encountered values in O(1) average time.',
      'Return a non-nil empty slice when `len(items) == 0`.',
    ],
    starterCode: `package practice

// Unique returns a new slice with duplicate items removed while preserving order.
func Unique[T comparable](items []T) []T {
\t// TODO: track seen elements and append first occurrences.
\treturn make([]T, 0)
}
`,
    visibleTest: `package practice

import (
\t"reflect"
\t"testing"
)

func TestUnique(t *testing.T) {
\tif got := Unique([]int{4, 2, 4, 1, 2, 9}); !reflect.DeepEqual(got, []int{4, 2, 1, 9}) {
\t\tt.Fatalf("Unique(ints) = %v, want [4 2 1 9]", got)
\t}
\tif got := Unique([]int(nil)); len(got) != 0 {
\t\tt.Fatalf("Unique(nil) length = %d, want 0", len(got))
\t}
}
`,
    hiddenTest: `package practice

import (
\t"reflect"
\t"testing"
)

func TestUniqueHidden(t *testing.T) {
\tin := []string{"x", "y", "x", "z", "y", "w"}
\tgot := Unique(in)
\tif !reflect.DeepEqual(got, []string{"x", "y", "z", "w"}) {
\t\tt.Fatalf("got %v", got)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-basics-fizzbuzz',
    title: 'FizzBuzz Table',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 8,
    summary:
      'Generate deterministic FizzBuzz sequences with boundary validation.',
    instructions:
      'Implement FizzBuzz(n int) []string for 1..n. Multiples of 3 become "Fizz", multiples of 5 become "Buzz", multiples of 15 become "FizzBuzz", and other integers use strconv.Itoa. Return an empty slice if n <= 0.',
    hints: [
      'Check `n <= 0` first and return `[]string{}`.',
      'Preallocate `out := make([]string, 0, n)` and check `i%15 == 0` before checking 3 or 5.',
    ],
    starterCode: `package practice

import "strconv"

// FizzBuzz produces FizzBuzz labels for 1..n.
func FizzBuzz(n int) []string {
\t_ = strconv.Itoa
\t// TODO: handle n <= 0 and populate 1..n.
\treturn []string{}
}
`,
    visibleTest: `package practice

import (
\t"reflect"
\t"testing"
)

func TestFizzBuzz(t *testing.T) {
\tif got := FizzBuzz(0); len(got) != 0 {
\t\tt.Fatalf("FizzBuzz(0) = %v, want empty", got)
\t}
\twant := []string{"1", "2", "Fizz", "4", "Buzz", "Fizz", "7", "8", "Fizz", "Buzz", "11", "Fizz", "13", "14", "FizzBuzz"}
\tif got := FizzBuzz(15); !reflect.DeepEqual(got, want) {
\t\tt.Fatalf("FizzBuzz(15) = %v, want %v", got, want)
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestFizzBuzzHidden(t *testing.T) {
\tgot := FizzBuzz(30)
\tif len(got) != 30 || got[29] != "FizzBuzz" || got[19] != "Buzz" {
\t\tt.Fatalf("unexpected FizzBuzz(30): %v", got)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-errors-wrapping',
    title: 'Custom Error Wrapping',
    track: 'Interfaces & Errors',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Implement structured error wrapping compatible with errors.Is and errors.As.',
    instructions:
      'Complete OpError (Error() and Unwrap() error) and LookupPort(service string, registry map[string]int) (int, error). Return a wrapped ErrServiceNotFound when missing and ErrInvalidPort when port <= 0 or > 65535.',
    hints: [
      'Implement `Unwrap() error { return e.Err }` on `*OpError` so `errors.Is` and `errors.As` traverse the error chain.',
      'Include the operation and service name in `OpError.Error()`.',
    ],
    starterCode: `package practice

import (
\t"errors"
\t"fmt"
)

var (
\tErrServiceNotFound = errors.New("service not found")
\tErrInvalidPort     = errors.New("invalid port")
)

type OpError struct {
\tOp      string
\tService string
\tErr     error
}

func (e *OpError) Error() string {
\t// TODO: format error message with Op, Service, and Err.
\treturn fmt.Sprintf("%s", e.Op)
}

func (e *OpError) Unwrap() error {
\t// TODO: return underlying error for errors.Is / errors.As.
\treturn nil
}

func LookupPort(service string, registry map[string]int) (int, error) {
\t// TODO: check registry presence and validate port range 1..65535.
\treturn 0, nil
}
`,
    visibleTest: `package practice

import (
\t"errors"
\t"testing"
)

func TestLookupPort(t *testing.T) {
\treg := map[string]int{"api": 8080, "broken": 0, "high": 70000}
\tif port, err := LookupPort("api", reg); err != nil || port != 8080 {
\t\tt.Fatalf("LookupPort(api) = (%d, %v), want (8080, nil)", port, err)
\t}
\t_, err := LookupPort("worker", reg)
\tif !errors.Is(err, ErrServiceNotFound) {
\t\tt.Fatalf("expected ErrServiceNotFound, got %v", err)
\t}
\tvar opErr *OpError
\tif !errors.As(err, &opErr) || opErr.Service != "worker" {
\t\tt.Fatalf("expected *OpError for worker, got %#v", opErr)
\t}
}
`,
    hiddenTest: `package practice

import (
\t"errors"
\t"testing"
)

func TestLookupPortHidden(t *testing.T) {
\tif _, err := LookupPort("neg", map[string]int{"neg": -1}); !errors.Is(err, ErrInvalidPort) {
\t\tt.Fatalf("expected ErrInvalidPort for -1, got %v", err)
\t}
\tif p, err := LookupPort("max", map[string]int{"max": 65535}); err != nil || p != 65535 {
\t\tt.Fatalf("expected 65535 valid, got (%d, %v)", p, err)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-cache-lru',
    title: 'Bounded LRU Cache',
    track: 'Interfaces & Errors',
    difficulty: 'Intermediate',
    estimatedMinutes: 18,
    summary:
      'Build an O(1) generic Least Recently Used cache using container/list.',
    instructions:
      'Complete LRUCache[K comparable, V any] with NewLRU, Get, Put, and Len. Reading or updating an existing key promotes it to most-recently-used; inserting past capacity evicts the least-recently-used entry.',
    hints: [
      'Store `*list.Element` pointers in `map[K]*list.Element` where each element holds a `{key K; value V}` struct.',
      'Use `l.MoveToFront(elem)` on hits and `l.Back()` + `l.Remove(back)` when exceeding capacity.',
    ],
    starterCode: `package practice

import "container/list"

type lruEntry[K comparable, V any] struct {
\tkey   K
\tvalue V
}

type LRUCache[K comparable, V any] struct {
\tcapacity int
\titems    map[K]*list.Element
\torder    *list.List
}

func NewLRU[K comparable, V any](capacity int) *LRUCache[K, V] {
\tif capacity < 1 {
\t\tcapacity = 1
\t}
\treturn &LRUCache[K, V]{
\t\tcapacity: capacity,
\t\titems:    make(map[K]*list.Element, capacity),
\t\torder:    list.New(),
\t}
}

func (c *LRUCache[K, V]) Get(key K) (V, bool) {
\t// TODO: return value and promote entry to front.
\tvar zero V
\treturn zero, false
}

func (c *LRUCache[K, V]) Put(key K, value V) {
\t// TODO: update existing or insert new and evict least-recently-used if over capacity.
\t_ = lruEntry[K, V]{key: key, value: value}
}

func (c *LRUCache[K, V]) Len() int {
\treturn c.order.Len()
}
`,
    visibleTest: `package practice

import "testing"

func TestLRUCache(t *testing.T) {
\tcache := NewLRU[string, int](2)
\tcache.Put("a", 1)
\tcache.Put("b", 2)
\tif got, ok := cache.Get("a"); !ok || got != 1 {
\t\tt.Fatalf("Get(a) = (%d, %v), want (1, true)", got, ok)
\t}
\tcache.Put("c", 3)
\tif _, ok := cache.Get("b"); ok {
\t\tt.Fatalf("expected b to be evicted")
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestLRUCacheHidden(t *testing.T) {
\tc := NewLRU[int, string](1)
\tc.Put(1, "one")
\tc.Put(2, "two")
\tif c.Len() != 1 {
\t\tt.Fatalf("Len = %d, want 1", c.Len())
\t}
\tif v, ok := c.Get(2); !ok || v != "two" {
\t\tt.Fatalf("Get(2) = (%q, %v)", v, ok)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-retry-backoff',
    title: 'Retry with Exponential Backoff',
    track: 'Interfaces & Errors',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Retry transient failures with exponential delays and context cancellation.',
    instructions:
      'Implement Retry(ctx context.Context, maxAttempts int, baseDelay time.Duration, fn func(context.Context) error) error. Stop immediately on nil error, context cancellation, or a PermanentError.',
    hints: [
      'Check `errors.As(err, &perm)` so non-retryable errors exit immediately without sleeping.',
      'Use `select { case <-ctx.Done(): return ctx.Err(); case <-timer.C: }` for interruptible backoff sleeps.',
    ],
    starterCode: `package practice

import (
\t"context"
\t"errors"
\t"time"
)

type PermanentError struct {
\tErr error
}

func (e *PermanentError) Error() string { return e.Err.Error() }
func (e *PermanentError) Unwrap() error { return e.Err }

func Retry(
\tctx context.Context,
\tmaxAttempts int,
\tbaseDelay time.Duration,
\tfn func(context.Context) error,
) error {
\t_ = errors.As
\t// TODO: implement retry loop, permanent error short-circuit, and backoff sleep.
\treturn fn(ctx)
}
`,
    visibleTest: `package practice

import (
\t"context"
\t"errors"
\t"testing"
\t"time"
)

func TestRetry(t *testing.T) {
\tattempts := 0
\terr := Retry(context.Background(), 4, time.Millisecond, func(context.Context) error {
\t\tattempts++
\t\tif attempts < 3 {
\t\t\treturn errors.New("transient")
\t\t}
\t\treturn nil
\t})
\tif err != nil || attempts != 3 {
\t\tt.Fatalf("Retry() = (%v, %d), want (nil, 3)", err, attempts)
\t}
}
`,
    hiddenTest: `package practice

import (
\t"context"
\t"errors"
\t"testing"
\t"time"
)

func TestRetryHidden(t *testing.T) {
\troot := errors.New("fatal")
\tattempts := 0
\terr := Retry(context.Background(), 5, time.Millisecond, func(context.Context) error {
\t\tattempts++
\t\treturn &PermanentError{Err: root}
\t})
\tif !errors.Is(err, root) || attempts != 1 {
\t\tt.Fatalf("permanent retry = (%v, %d)", err, attempts)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-semver-sort',
    title: 'Semver Sort',
    track: 'Interfaces & Errors',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary: 'Parse and sort semantic versions (`vMAJOR.MINOR.PATCH`) cleanly.',
    instructions:
      'Implement ParseSemver(raw string) (Semver, error) and SortSemver(versions []string) ([]string, error). Accept optional leading "v", require three non-negative integer parts, and return a new sorted slice ascending.',
    hints: [
      'Trim an optional `"v"` prefix with `strings.TrimPrefix(raw, "v")`, then split by `"."` into 3 segments.',
      'Sort comparing Major, then Minor, then Patch without mutating the caller slice.',
    ],
    starterCode: `package practice

import (
\t"errors"
\t"strconv"
\t"strings"
)

type Semver struct {
\tMajor int
\tMinor int
\tPatch int
\tRaw   string
}

var ErrInvalidSemver = errors.New("invalid semantic version")

func ParseSemver(raw string) (Semver, error) {
\t_ = strconv.Atoi
\t_ = strings.TrimPrefix
\t// TODO: parse major.minor.patch with optional v prefix.
\treturn Semver{}, ErrInvalidSemver
}

func SortSemver(versions []string) ([]string, error) {
\t// TODO: parse all versions, sort ascending, and return raw strings.
\treturn nil, ErrInvalidSemver
}
`,
    visibleTest: `package practice

import (
\t"reflect"
\t"testing"
)

func TestSortSemver(t *testing.T) {
\tgot, err := SortSemver([]string{"v1.10.0", "1.2.1", "v1.2.0", "2.0.0", "v0.9.4"})
\tif err != nil {
\t\tt.Fatalf("unexpected error: %v", err)
\t}
\twant := []string{"v0.9.4", "v1.2.0", "1.2.1", "v1.10.0", "2.0.0"}
\tif !reflect.DeepEqual(got, want) {
\t\tt.Fatalf("got %v, want %v", got, want)
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestSortSemverHidden(t *testing.T) {
\tif _, err := ParseSemver("v1.-2.0"); err == nil {
\t\tt.Fatalf("expected error on negative minor version")
\t}
\tif _, err := SortSemver([]string{"v1.2"}); err == nil {
\t\tt.Fatalf("expected error on missing patch")
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-context-timeout',
    title: 'Context Cancellation Timeout',
    track: 'Concurrency',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary: 'Enforce strict context deadlines without leaking goroutines.',
    instructions:
      'Implement FetchWithTimeout(ctx context.Context, timeout time.Duration, work func(context.Context) (string, error)) (string, error). Derive a timeout context, run work in a goroutine with a buffered result channel (size 1), and return ctx.Err() if deadline expires first.',
    hints: [
      'Always `defer cancel()` right after `context.WithTimeout(ctx, timeout)`.',
      'Make the result channel buffered (`make(chan result, 1)`) so the worker goroutine exits cleanly.',
    ],
    starterCode: `package practice

import (
\t"context"
\t"time"
)

func FetchWithTimeout(
\tctx context.Context,
\ttimeout time.Duration,
\twork func(context.Context) (string, error),
) (string, error) {
\t// TODO: derive timeout context, run work concurrently without goroutine leaks.
\treturn work(ctx)
}
`,
    visibleTest: `package practice

import (
\t"context"
\t"errors"
\t"testing"
\t"time"
)

func TestFetchWithTimeout(t *testing.T) {
\tif got, err := FetchWithTimeout(context.Background(), 50*time.Millisecond, func(context.Context) (string, error) {
\t\treturn "ready", nil
\t}); err != nil || got != "ready" {
\t\tt.Fatalf("fast work = (%q, %v)", got, err)
\t}
\t_, err := FetchWithTimeout(context.Background(), 10*time.Millisecond, func(context.Context) (string, error) {
\t\ttime.Sleep(60 * time.Millisecond)
\t\treturn "late", nil
\t})
\tif !errors.Is(err, context.DeadlineExceeded) {
\t\tt.Fatalf("slow work error = %v, want DeadlineExceeded", err)
\t}
}
`,
    hiddenTest: `package practice

import (
\t"context"
\t"errors"
\t"testing"
\t"time"
)

func TestFetchWithTimeoutHiddenCancel(t *testing.T) {
\tctx, cancel := context.WithCancel(context.Background())
\tcancel()
\t_, err := FetchWithTimeout(ctx, time.Second, func(c context.Context) (string, error) {
\t\t<-c.Done()
\t\treturn "", c.Err()
\t})
\tif !errors.Is(err, context.Canceled) {
\t\tt.Fatalf("expected Canceled, got %v", err)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-worker-pool',
    title: 'Worker Pool Fan-Out',
    track: 'Concurrency',
    difficulty: 'Intermediate',
    estimatedMinutes: 18,
    summary:
      'Process tasks across bounded workers while preserving output order.',
    instructions:
      'Implement ProcessPool[T any, R any](ctx context.Context, workers int, items []T, fn func(context.Context, T) (R, error)) ([]R, error). Run at most workers goroutines concurrently, preserve result index order, and abort cleanly on error.',
    hints: [
      'Send `(index, value)` jobs over a channel so each worker writes to `results[job.index]`.',
      'Derive `ctx, cancel := context.WithCancel(ctx)` and cancel when the first worker returns an error.',
    ],
    starterCode: `package practice

import (
\t"context"
\t"sync"
)

func ProcessPool[T any, R any](
\tctx context.Context,
\tworkers int,
\titems []T,
\tfn func(context.Context, T) (R, error),
) ([]R, error) {
\tvar _ sync.WaitGroup
\t_ = fn
\t_ = workers
\t// TODO: distribute work across bounded workers and preserve item order.
\treturn make([]R, len(items)), ctx.Err()
}
`,
    visibleTest: `package practice

import (
\t"context"
\t"reflect"
\t"testing"
)

func TestProcessPool(t *testing.T) {
\tgot, err := ProcessPool(context.Background(), 2, []int{1, 2, 3, 4}, func(_ context.Context, v int) (int, error) {
\t\treturn v * v, nil
\t})
\tif err != nil || !reflect.DeepEqual(got, []int{1, 4, 9, 16}) {
\t\tt.Fatalf("ProcessPool() = (%v, %v)", got, err)
\t}
}
`,
    hiddenTest: `package practice

import (
\t"context"
\t"errors"
\t"testing"
)

func TestProcessPoolHiddenError(t *testing.T) {
\tboom := errors.New("boom")
\t_, err := ProcessPool(context.Background(), 2, []int{1, 2, 3}, func(_ context.Context, v int) (int, error) {
\t\tif v == 2 {
\t\t\treturn 0, boom
\t\t}
\t\treturn v, nil
\t})
\tif !errors.Is(err, boom) {
\t\tt.Fatalf("expected boom, got %v", err)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-rate-limiter',
    title: 'Rate Limiter Token Bucket',
    track: 'Concurrency',
    difficulty: 'Advanced',
    estimatedMinutes: 20,
    summary:
      'Thread-safe token bucket limiter with injectable clock for deterministic tests.',
    instructions:
      'Complete TokenBucket (NewTokenBucket and Allow() bool) protected by sync.Mutex. Refill tokens lazily based on elapsed time from the injected now() clock, capped at burst, and consume 1 token when >= 1.0 is available.',
    hints: [
      'Compute `elapsed := now.Sub(b.last).Seconds()` under mutex lock and add `elapsed * b.ratePerSec` clamped to `float64(b.burst)`.',
      'If `b.tokens >= 1.0`, subtract `1.0` and return `true`.',
    ],
    starterCode: `package practice

import (
\t"sync"
\t"time"
)

type TokenBucket struct {
\tmu         sync.Mutex
\tratePerSec float64
\tburst      float64
\ttokens     float64
\tlast       time.Time
\tnow        func() time.Time
}

func NewTokenBucket(ratePerSec float64, burst int, now func() time.Time) *TokenBucket {
\tif now == nil {
\t\tnow = time.Now
\t}
\tif burst < 1 {
\t\tburst = 1
\t}
\treturn &TokenBucket{
\t\tratePerSec: ratePerSec,
\t\tburst:      float64(burst),
\t\ttokens:     float64(burst),
\t\tlast:       now(),
\t\tnow:        now,
\t}
}

func (b *TokenBucket) Allow() bool {
\t// TODO: lock mutex, refill tokens based on elapsed time, clamp to burst, consume 1.
\treturn false
}
`,
    visibleTest: `package practice

import (
\t"testing"
\t"time"
)

func TestTokenBucket(t *testing.T) {
\tcurrent := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
\tb := NewTokenBucket(2, 3, func() time.Time { return current })
\tfor i := 0; i < 3; i++ {
\t\tif !b.Allow() {
\t\t\tt.Fatalf("expected burst token %d", i+1)
\t\t}
\t}
\tif b.Allow() {
\t\tt.Fatalf("expected 4th immediate token to fail")
\t}
\tcurrent = current.Add(600 * time.Millisecond)
\tif !b.Allow() {
\t\tt.Fatalf("expected refilled token")
\t}
}
`,
    hiddenTest: `package practice

import (
\t"testing"
\t"time"
)

func TestTokenBucketHiddenCap(t *testing.T) {
\tcur := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
\tb := NewTokenBucket(5, 2, func() time.Time { return cur })
\tcur = cur.Add(10 * time.Second)
\tif !b.Allow() || !b.Allow() || b.Allow() {
\t\tt.Fatalf("expected strict burst cap of 2")
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-ring-buffer',
    title: 'Ring Buffer',
    track: 'Concurrency',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary: 'Bounded circular queue with O(1) push/pop and overwrite policy.',
    instructions:
      'Implement a fixed-capacity generic RingBuffer[T any] with Push(v T), Pop() (T, bool), and Len() int. When full, Push overwrites the oldest element and advances the read cursor.',
    hints: [
      'Track `head` (read index), `count`, and compute write index as `(head + count) % cap`.',
      'When `count == len(buf)`, overwrite `data[head]` and advance `head = (head + 1) % cap`.',
    ],
    starterCode: `package practice

type RingBuffer[T any] struct {
\tdata  []T
\thead  int
\tcount int
}

func NewRingBuffer[T any](capacity int) *RingBuffer[T] {
\tif capacity < 1 {
\t\tcapacity = 1
\t}
\treturn &RingBuffer[T]{data: make([]T, capacity)}
}

func (r *RingBuffer[T]) Push(value T) {
\t// TODO: write value at tail and advance head when overwriting oldest entry.
\t_ = value
}

func (r *RingBuffer[T]) Pop() (T, bool) {
\t// TODO: read oldest item if count > 0.
\tvar zero T
\treturn zero, false
}

func (r *RingBuffer[T]) Len() int {
\treturn r.count
}
`,
    visibleTest: `package practice

import "testing"

func TestRingBuffer(t *testing.T) {
\trb := NewRingBuffer[string](3)
\trb.Push("a")
\trb.Push("b")
\trb.Push("c")
\trb.Push("d")
\tfor _, want := range []string{"b", "c", "d"} {
\t\tgot, ok := rb.Pop()
\t\tif !ok || got != want {
\t\t\tt.Fatalf("Pop() = (%q, %v), want (%q, true)", got, ok, want)
\t\t}
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestRingBufferHiddenWrap(t *testing.T) {
\trb := NewRingBuffer[int](2)
\tfor i := 1; i <= 5; i++ {
\t\trb.Push(i)
\t}
\tv1, ok1 := rb.Pop()
\tv2, ok2 := rb.Pop()
\tif !ok1 || !ok2 || v1 != 4 || v2 != 5 || rb.Len() != 0 {
\t\tt.Fatalf("unexpected ring drain: %d %d len=%d", v1, v2, rb.Len())
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-http-middleware',
    title: 'Middleware Chain',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Compose net/http middleware in predictable outer-to-inner execution order.',
    instructions:
      'Implement Chain(h http.Handler, middlewares ...Middleware) http.Handler and RequestIDMiddleware(headerName string) Middleware. Chain applies middlewares[0] outermost; RequestIDMiddleware generates "req-generated" when missing.',
    hints: [
      'Iterate backwards from `len(middlewares) - 1` down to `0` wrapping `h = middlewares[i](h)`.',
      'Set `w.Header().Set(headerName, id)` before calling `next.ServeHTTP`.',
    ],
    starterCode: `package practice

import "net/http"

type Middleware func(http.Handler) http.Handler

func Chain(h http.Handler, middlewares ...Middleware) http.Handler {
\t// TODO: compose middlewares in reverse order.
\treturn h
}

func RequestIDMiddleware(headerName string) Middleware {
\treturn func(next http.Handler) http.Handler {
\t\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\t\t// TODO: read or default headerName and write it to w.Header().
\t\t\tnext.ServeHTTP(w, r)
\t\t})
\t}
}
`,
    visibleTest: `package practice

import (
\t"net/http"
\t"net/http/httptest"
\t"testing"
)

func TestMiddlewareChain(t *testing.T) {
\tvar trace string
\trec := func(tag string) Middleware {
\t\treturn func(next http.Handler) http.Handler {
\t\t\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\t\t\ttrace += tag + ">"
\t\t\t\tnext.ServeHTTP(w, r)
\t\t\t\ttrace += "<" + tag
\t\t\t})
\t\t}
\t}
\th := Chain(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { trace += "H" }), RequestIDMiddleware("X-Request-Id"), rec("A"), rec("B"))
\tw := httptest.NewRecorder()
\th.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/ping", nil))
\tif trace != "A>B>H<B<A" || w.Header().Get("X-Request-Id") != "req-generated" {
\t\tt.Fatalf("trace=%q header=%q", trace, w.Header().Get("X-Request-Id"))
\t}
}
`,
    hiddenTest: `package practice

import (
\t"net/http"
\t"net/http/httptest"
\t"testing"
)

func TestMiddlewareChainHiddenEcho(t *testing.T) {
\th := Chain(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }), RequestIDMiddleware("X-Trace"))
\treq := httptest.NewRequest(http.MethodGet, "/", nil)
\treq.Header.Set("X-Trace", "custom-99")
\tw := httptest.NewRecorder()
\th.ServeHTTP(w, req)
\tif w.Header().Get("X-Trace") != "custom-99" {
\t\tt.Fatalf("got %q", w.Header().Get("X-Trace"))
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-http-health-router',
    title: 'HTTP Health Router',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Implement Kubernetes-style /health/live and /health/ready JSON endpoints.',
    instructions:
      'Complete NewHealthHandler(readyCheck func() bool) http.Handler. Serve GET /health/live with 200 {"status":"ok"}, GET /health/ready with 200 {"status":"ready"} or 503 {"status":"unavailable"}. Reject non-GET with 405.',
    hints: [
      'Check `r.Method != http.MethodGet` and return `http.StatusMethodNotAllowed`.',
      'Set `Content-Type: application/json` before writing status code.',
    ],
    starterCode: `package practice

import (
\t"encoding/json"
\t"net/http"
)

func NewHealthHandler(readyCheck func() bool) http.Handler {
\tmux := http.NewServeMux()
\t_ = json.NewEncoder
\t_ = readyCheck
\t// TODO: register /health/live and /health/ready routes with JSON payloads.
\treturn mux
}
`,
    visibleTest: `package practice

import (
\t"net/http"
\t"net/http/httptest"
\t"testing"
)

func TestHealthHandler(t *testing.T) {
\tready := false
\th := NewHealthHandler(func() bool { return ready })
\tw := httptest.NewRecorder()
\th.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health/live", nil))
\tif w.Code != http.StatusOK {
\t\tt.Fatalf("live status = %d", w.Code)
\t}
\tw2 := httptest.NewRecorder()
\th.ServeHTTP(w2, httptest.NewRequest(http.MethodGet, "/health/ready", nil))
\tif w2.Code != http.StatusServiceUnavailable {
\t\tt.Fatalf("not ready status = %d", w2.Code)
\t}
}
`,
    hiddenTest: `package practice

import (
\t"net/http"
\t"net/http/httptest"
\t"testing"
)

func TestHealthHandlerHiddenMethod(t *testing.T) {
\th := NewHealthHandler(func() bool { return true })
\tw := httptest.NewRecorder()
\th.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/health/ready", nil))
\tif w.Code != http.StatusMethodNotAllowed {
\t\tt.Fatalf("POST status = %d, want 405", w.Code)
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-config-env-parser',
    title: 'Config Env Parser',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Parse and validate typed runtime configuration from an environment lookup map.',
    instructions:
      'Implement LoadConfig(lookup func(string) (string, bool)) (ServiceConfig, error). Parse APP_PORT (default 8080, 1..65535), APP_TIMEOUT (default 5s, > 0), and APP_DEBUG (default false).',
    hints: [
      'Trim surrounding whitespace on looked-up values and treat empty strings as unset defaults.',
      'Validate port range 1..65535 and timeout > 0.',
    ],
    starterCode: `package practice

import (
\t"strconv"
\t"strings"
\t"time"
)

type ServiceConfig struct {
\tPort    int
\tTimeout time.Duration
\tDebug   bool
}

func LoadConfig(lookup func(string) (string, bool)) (ServiceConfig, error) {
\t_ = strconv.Atoi
\t_ = strings.TrimSpace
\t// TODO: apply defaults and validate APP_PORT, APP_TIMEOUT, APP_DEBUG.
\treturn ServiceConfig{}, nil
}
`,
    visibleTest: `package practice

import (
\t"testing"
\t"time"
)

func TestLoadConfig(t *testing.T) {
\tcfg, err := LoadConfig(func(string) (string, bool) { return "", false })
\tif err != nil || cfg.Port != 8080 || cfg.Timeout != 5*time.Second || cfg.Debug {
\t\tt.Fatalf("defaults = (%+v, %v)", cfg, err)
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestLoadConfigHiddenInvalid(t *testing.T) {
\tbad := map[string]string{"APP_PORT": "70000"}
\tif _, err := LoadConfig(func(k string) (string, bool) { v, ok := bad[k]; return v, ok }); err == nil {
\t\tt.Fatalf("expected error on port 70000")
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-json-schema-validator',
    title: 'JSON Schema Validator',
    track: 'Systems & Backend',
    difficulty: 'Advanced',
    estimatedMinutes: 20,
    summary:
      'Decode and validate strict API request payloads with DisallowUnknownFields.',
    instructions:
      'Implement DecodeCreateUser(raw []byte) (CreateUserRequest, error). Reject unknown JSON fields, trailing tokens, empty Name, invalid Email, and Age outside 13..130.',
    hints: [
      'Use `dec := json.NewDecoder(bytes.NewReader(raw))` and call `dec.DisallowUnknownFields()`.',
      'Attempt a second `Decode` expecting `io.EOF` so trailing JSON tokens are rejected.',
    ],
    starterCode: `package practice

import (
\t"bytes"
\t"encoding/json"
\t"errors"
\t"io"
\t"strings"
)

type CreateUserRequest struct {
\tName  string \`json:"name"\`
\tEmail string \`json:"email"\`
\tAge   int    \`json:"age"\`
}

var ErrValidation = errors.New("invalid request payload")

func DecodeCreateUser(raw []byte) (CreateUserRequest, error) {
\t_ = bytes.NewReader
\t_ = json.NewDecoder
\t_ = io.EOF
\t_ = strings.Contains
\t// TODO: reject unknown fields, trailing bytes, and invalid field constraints.
\treturn CreateUserRequest{}, ErrValidation
}
`,
    visibleTest: `package practice

import "testing"

func TestDecodeCreateUser(t *testing.T) {
\treq, err := DecodeCreateUser([]byte(\`{"name":"Ada","email":"ada@example.com","age":28}\`))
\tif err != nil || req.Name != "Ada" {
\t\tt.Fatalf("valid payload failed: %+v %v", req, err)
\t}
\tif _, err := DecodeCreateUser([]byte(\`{"name":"Ada","email":"ada@example.com","age":28,"admin":true}\`)); err == nil {
\t\tt.Fatalf("expected error on unknown field")
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestDecodeCreateUserHiddenTrailing(t *testing.T) {
\tif _, err := DecodeCreateUser([]byte(\`{"name":"Ada","email":"ada@example.com","age":28}{"x":1}\`)); err == nil {
\t\tt.Fatalf("expected error on trailing object")
\t}
}
`,
  }),
  goExercise({
    exerciseId: 'go-audit-redactor',
    title: 'Structured Audit Redactor',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Recursively redact sensitive keys from structured audit maps without mutating inputs.',
    instructions:
      'Implement RedactAudit(record map[string]any) map[string]any. Return a deep-copied map where keys matching (case-insensitively) "password", "token", "secret", "authorization", or "api_key" are replaced with "[REDACTED]".',
    hints: [
      'Normalize keys with `strings.ToLower(strings.TrimSpace(k))` before checking the sensitive-key set.',
      'Clone nested `map[string]any` and `[]any` recursively so inputs are never mutated.',
    ],
    starterCode: `package practice

import "strings"

const RedactedValue = "[REDACTED]"

func RedactAudit(record map[string]any) map[string]any {
\t_ = strings.ToLower
\t// TODO: clone record and redact sensitive keys recursively.
\treturn make(map[string]any)
}
`,
    visibleTest: `package practice

import "testing"

func TestRedactAudit(t *testing.T) {
\tin := map[string]any{"actor": "alice", "Authorization": "Bearer secret"}
\tout := RedactAudit(in)
\tif out["Authorization"] != RedactedValue || in["Authorization"] != "Bearer secret" {
\t\tt.Fatalf("unexpected redaction result: %v", out)
\t}
}
`,
    hiddenTest: `package practice

import "testing"

func TestRedactAuditHiddenNested(t *testing.T) {
\tin := map[string]any{"nested": map[string]any{"api_key": "k1", "ok": true}}
\tout := RedactAudit(in)
\tnested := out["nested"].(map[string]any)
\tif nested["api_key"] != RedactedValue || nested["ok"] != true {
\t\tt.Fatalf("unexpected nested redaction: %v", nested)
\t}
}
`,
  }),
  // 19. Seed matching existing E2E / integration fixture ('go-two-sum', version '1.0.0')
  goExercise({
    exerciseId: 'go-two-sum',
    exerciseVersion: '1.0.0',
    title: 'Two Sum',
    track: 'Fundamentals',
    difficulty: 'Beginner',
    estimatedMinutes: 8,
    summary:
      'Return indices of the two numbers that add up to target in O(n) time.',
    instructions:
      'Implement TwoSum(nums []int, target int) []int returning the two 0-based indices whose values sum to target, or nil if none exist.',
    hints: [
      'Store previously visited `value -> index` pairs in a map so each lookup is O(1).',
      'Check `target - num` before inserting `num` so an element is never paired with itself.',
    ],
    goMod: 'module stackatlas.local/exercise\n\ngo 1.22\n',
    starterCode: `package exercise

func TwoSum(nums []int, target int) []int {
\t// TODO: find two indices adding up to target in O(n) time.
\treturn nil
}
`,
    visibleTest: `package exercise

import (
\t"reflect"
\t"testing"
)

func TestTwoSum(t *testing.T) {
\tgot := TwoSum([]int{2, 7, 11, 15}, 9)
\twant := []int{0, 1}
\tif !reflect.DeepEqual(got, want) {
\t\tt.Fatalf("got %v, want %v", got, want)
\t}
}
`,
    hiddenTest: `package exercise

import (
\t"reflect"
\t"testing"
)

func TestTwoSumHidden(t *testing.T) {
\tif got := TwoSum([]int{3, 3}, 6); !reflect.DeepEqual(got, []int{0, 1}) {
\t\tt.Fatalf("duplicate pair got %v, want [0 1]", got)
\t}
\tif got := TwoSum([]int{1, 2, 3}, 99); got != nil {
\t\tt.Fatalf("missing pair got %v, want nil", got)
\t}
}
`,
    limits: {
      timeout_ms: 5_000,
      memory_mb: 256,
      cpu_millicores: 500,
      pids_limit: 32,
      max_output_bytes: 65_536,
    },
  }),
  // 20-21. Python exercises (python / python_unittest)
  {
    exerciseId: 'py-rate-window',
    exerciseVersion: 'v1',
    title: 'Sliding Window Rate Limiter',
    track: 'Backend Python',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Implement a per-key sliding-window rate limiter using collections.deque.',
    instructions:
      'Implement SlidingWindowLimiter(max_requests: int, window_seconds: float) with allow(key: str, now: float) -> bool. Evict timestamps <= now - window_seconds before checking capacity.',
    hints: [
      'Store a `collections.deque()` per key and pop timestamps from the left while `dq[0] <= now - self.window_seconds`.',
      'Append `now` and return `True` only when `len(dq) < self.max_requests`.',
    ],
    runtime: 'python',
    graderMode: 'python_unittest',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.py',
        content: `from collections import deque


class SlidingWindowLimiter:
    def __init__(self, max_requests: int, window_seconds: float) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = {}

    def allow(self, key: str, now: float) -> bool:
        # TODO: evict expired entries and enforce max_requests within window_seconds.
        return False
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'test_solution.py',
        content: `import unittest
from solution import SlidingWindowLimiter


class TestSlidingWindowLimiter(unittest.TestCase):
    def test_enforces_quota_and_recovers(self) -> None:
        limiter = SlidingWindowLimiter(2, 10.0)
        self.assertTrue(limiter.allow("ip:1", 100.0))
        self.assertTrue(limiter.allow("ip:1", 104.0))
        self.assertFalse(limiter.allow("ip:1", 105.0))
        self.assertTrue(limiter.allow("ip:1", 110.0))


if __name__ == "__main__":
    unittest.main()
`,
      },
    ],
    hiddenTestFiles: [
      {
        path: 'test_hidden_edge.py',
        content: `import unittest
from solution import SlidingWindowLimiter


class TestSlidingWindowLimiterHidden(unittest.TestCase):
    def test_isolates_independent_keys(self) -> None:
        limiter = SlidingWindowLimiter(1, 5.0)
        self.assertTrue(limiter.allow("a", 1.0))
        self.assertFalse(limiter.allow("a", 2.0))
        self.assertTrue(limiter.allow("b", 2.0))


if __name__ == "__main__":
    unittest.main()
`,
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  {
    exerciseId: 'py-log-aggregator',
    exerciseVersion: 'v1',
    title: 'Structured Log Error Aggregator',
    track: 'Backend Python',
    difficulty: 'Beginner',
    estimatedMinutes: 10,
    summary:
      'Parse JSONL access logs and summarize 5xx error counts per service.',
    instructions:
      'Implement summarize_errors(lines: list[str]) -> dict[str, int] counting records with status >= 500 per "service" field while skipping malformed JSON lines safely.',
    hints: [
      'Wrap `json.loads(line)` in `try/except ValueError` so corrupted lines are ignored.',
      'Check `isinstance(row, dict)` and `isinstance(row.get("status"), int) and row["status"] >= 500`.',
    ],
    runtime: 'python',
    graderMode: 'python_unittest',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.py',
        content: `import json


def summarize_errors(lines: list[str]) -> dict[str, int]:
    # TODO: count 5xx responses per service while skipping malformed JSON lines.
    _ = json.loads
    return {}
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'test_solution.py',
        content: `import unittest
from solution import summarize_errors


class TestLogAggregator(unittest.TestCase):
    def test_counts_5xx_and_ignores_corrupt_lines(self) -> None:
        logs = [
            '{"service":"api","status":503}',
            'not-json',
            '{"service":"api","status":200}',
            '{"service":"billing","status":500}',
            '{"service":"api","status":502}',
        ]
        self.assertEqual(summarize_errors(logs), {"api": 2, "billing": 1})


if __name__ == "__main__":
    unittest.main()
`,
      },
    ],
    hiddenTestFiles: [
      {
        path: 'test_hidden_edge.py',
        content: `import unittest
from solution import summarize_errors


class TestLogAggregatorHidden(unittest.TestCase):
    def test_empty_and_missing_fields(self) -> None:
        self.assertEqual(summarize_errors(['{"status":500}', '[]', '']), {})


if __name__ == "__main__":
    unittest.main()
`,
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  // 22-23. JavaScript exercises (javascript / node_test)
  {
    exerciseId: 'js-async-pool',
    exerciseVersion: 'v1',
    title: 'Bounded Async Concurrency Pool',
    track: 'Node & TypeScript',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Execute async worker tasks with bounded parallelism while preserving result order.',
    instructions:
      'Export async function runPool(items, concurrency, worker) in solution.mjs running at most `concurrency` promises simultaneously and resolving results in original index order.',
    hints: [
      'Share an integer `nextIndex = 0` cursor across `Math.min(concurrency, items.length)` async worker loops.',
      'Store each resolved value into `results[index]` to preserve input order.',
    ],
    runtime: 'javascript',
    graderMode: 'node_test',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.mjs',
        content: `export async function runPool(items, concurrency, worker) {
  // TODO: run worker over items with at most \`concurrency\` active promises, preserving order.
  void concurrency;
  void worker;
  return new Array(items.length);
}
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'solution.test.mjs',
        content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { runPool } from './solution.mjs';

test('runPool preserves order and bounds concurrency', async () => {
  let active = 0;
  let peak = 0;
  const out = await runPool([1, 2, 3, 4, 5], 2, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return n * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50]);
  assert.ok(peak <= 2);
});
`,
      },
    ],
    hiddenTestFiles: [
      {
        path: 'hidden.test.mjs',
        content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { runPool } from './solution.mjs';

test('runPool handles empty input cleanly', async () => {
  const out = await runPool([], 3, async (x) => x);
  assert.deepEqual(out, []);
});
`,
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  {
    exerciseId: 'js-circuit-breaker',
    exerciseVersion: 'v1',
    title: 'State-Machine Circuit Breaker',
    track: 'Node & TypeScript',
    difficulty: 'Advanced',
    estimatedMinutes: 18,
    summary:
      'Protect downstream dependencies with CLOSED -> OPEN -> HALF_OPEN state transitions.',
    instructions:
      'Export class CircuitBreaker({ failureThreshold, cooldownMs, now }) with async execute(fn) and get state(). Open after failureThreshold consecutive failures, fast-fail while cooldown has not elapsed, and transition to HALF_OPEN after cooldown.',
    hints: [
      'Track `failures`, `openedAt`, and `state` (`CLOSED`, `OPEN`, `HALF_OPEN`).',
      'Reset `failures = 0` and return to `CLOSED` once a `HALF_OPEN` probe succeeds.',
    ],
    runtime: 'javascript',
    graderMode: 'node_test',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.mjs',
        content: `export class CircuitBreaker {
  constructor({ failureThreshold = 3, cooldownMs = 1000, now = () => Date.now() } = {}) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.now = now;
    this._state = 'CLOSED';
  }

  get state() {
    return this._state;
  }

  async execute(fn) {
    // TODO: enforce CLOSED / OPEN / HALF_OPEN transitions.
    return fn();
  }
}
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'solution.test.mjs',
        content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreaker } from './solution.mjs';

test('CircuitBreaker opens on threshold and recovers after cooldown', async () => {
  let clock = 1000;
  const cb = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 500, now: () => clock });
  await assert.rejects(() => cb.execute(async () => { throw new Error('boom'); }));
  await assert.rejects(() => cb.execute(async () => { throw new Error('boom'); }));
  assert.equal(cb.state, 'OPEN');
  await assert.rejects(() => cb.execute(async () => 'blocked'), /open/i);
  clock += 600;
  const res = await cb.execute(async () => 'ok');
  assert.equal(res, 'ok');
  assert.equal(cb.state, 'CLOSED');
});
`,
      },
    ],
    hiddenTestFiles: [
      {
        path: 'hidden.test.mjs',
        content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreaker } from './solution.mjs';

test('CircuitBreaker re-opens if half-open probe fails', async () => {
  let clock = 1000;
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 100, now: () => clock });
  await assert.rejects(() => cb.execute(async () => { throw new Error('fail'); }));
  assert.equal(cb.state, 'OPEN');
  clock += 150;
  await assert.rejects(() => cb.execute(async () => { throw new Error('still down'); }));
  assert.equal(cb.state, 'OPEN');
});
`,
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  // 24-25. SQL exercises (sql / sql_assert)
  {
    exerciseId: 'sql-cohort-retention',
    exerciseVersion: 'v1',
    title: 'Active User Cohort Retention',
    track: 'SQL & Data Engineering',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Compute returning users per signup month using SQL CTEs and joins.',
    instructions:
      'Write a SQL query in solution.sql returning columns (cohort_month, active_users) ordered by cohort_month ASC counting distinct users who have at least one event strictly after their signup month.',
    hints: [
      "Use `strftime('%Y-%m', signup_date)` to bucket signup cohorts in SQLite.",
      "Join `users` to `events` where `strftime('%Y-%m', event_date) > strftime('%Y-%m', signup_date)`.",
    ],
    runtime: 'sql',
    graderMode: 'sql_assert',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.sql',
        content: `-- Return (cohort_month, active_users) ordered by cohort_month ASC.
-- Tables: users(id, signup_date), events(id, user_id, event_date)
SELECT '' AS cohort_month, 0 AS active_users WHERE 1 = 0;
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'schema.sql',
        content: `CREATE TABLE users (id INTEGER PRIMARY KEY, signup_date TEXT NOT NULL);
CREATE TABLE events (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, event_date TEXT NOT NULL);
INSERT INTO users VALUES (1, '2026-01-05'), (2, '2026-01-10'), (3, '2026-02-02');
INSERT INTO events VALUES
  (10, 1, '2026-01-06'),
  (11, 1, '2026-02-14'),
  (12, 2, '2026-01-20'),
  (13, 3, '2026-03-01');
`,
      },
      {
        path: 'sample_assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: 'monthly cohort retention counts (visible sample)',
                expected_columns: ['cohort_month', 'active_users'],
                expected_rows: [
                  { cohort_month: '2026-01', active_users: 1 },
                  { cohort_month: '2026-02', active_users: 1 },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    hiddenTestFiles: [
      {
        path: 'seed.sql',
        content: `INSERT INTO users VALUES
  (4, '2026-01-25'),
  (5, '2026-02-15'),
  (6, '2026-03-01'),
  (7, '2026-04-02');
INSERT INTO events VALUES
  (14, 1, '2026-03-10'),
  (15, 4, '2026-02-01'),
  (16, 5, '2026-02-28'),
  (17, 7, '2026-05-03'),
  (18, 7, '2026-06-01');
`,
      },
      {
        path: 'assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: 'monthly cohort retention counts across visible and hidden edge cases',
                expected_columns: ['cohort_month', 'active_users'],
                expected_rows: [
                  { cohort_month: '2026-01', active_users: 2 },
                  { cohort_month: '2026-02', active_users: 1 },
                  { cohort_month: '2026-04', active_users: 1 },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  {
    exerciseId: 'sql-top-k-per-group',
    exerciseVersion: 'v1',
    title: 'Top-2 Revenue Per Region',
    track: 'SQL & Data Engineering',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Rank top accounts per region with SQL window functions (DENSE_RANK / ROW_NUMBER).',
    instructions:
      'Write a SQL query in solution.sql returning (region, account_name, revenue) for the top 2 accounts by revenue DESC within each region, ordered by region ASC, revenue DESC.',
    hints: [
      'Wrap a `ROW_NUMBER() OVER (PARTITION BY region ORDER BY revenue DESC, account_name ASC) AS rn` inside a CTE.',
      'Filter `WHERE rn <= 2` in the outer query and order by `region ASC, revenue DESC`.',
    ],
    runtime: 'sql',
    graderMode: 'sql_assert',
    entryPackage: '.',
    starterFiles: [
      {
        path: 'solution.sql',
        content: `-- Return top 2 accounts per region: (region, account_name, revenue)
-- Table: accounts(id, region, account_name, revenue)
SELECT '' AS region, '' AS account_name, 0 AS revenue WHERE 1 = 0;
`,
      },
    ],
    visibleTestFiles: [
      {
        path: 'schema.sql',
        content: `CREATE TABLE accounts (id INTEGER PRIMARY KEY, region TEXT NOT NULL, account_name TEXT NOT NULL, revenue INTEGER NOT NULL);
INSERT INTO accounts VALUES
  (1, 'APAC', 'Atlas', 900),
  (2, 'APAC', 'Boreal', 1200),
  (3, 'APAC', 'Cinder', 700),
  (4, 'EMEA', 'Delta', 1500),
  (5, 'EMEA', 'Echo', 1100),
  (6, 'EMEA', 'Fjord', 400);
`,
      },
      {
        path: 'sample_assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: 'top 2 accounts by revenue per region (visible sample)',
                expected_columns: ['region', 'account_name', 'revenue'],
                expected_rows: [
                  { region: 'APAC', account_name: 'Boreal', revenue: 1200 },
                  { region: 'APAC', account_name: 'Atlas', revenue: 900 },
                  { region: 'EMEA', account_name: 'Delta', revenue: 1500 },
                  { region: 'EMEA', account_name: 'Echo', revenue: 1100 },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    hiddenTestFiles: [
      {
        path: 'seed.sql',
        content: `INSERT INTO accounts VALUES
  (7, 'APAC', 'Zenith', 1500),
  (8, 'LATAM', 'Andes', 500),
  (9, 'AMER', 'North', 2100),
  (10, 'AMER', 'Oak', 1850),
  (11, 'AMER', 'Pine', 950);
`,
      },
      {
        path: 'assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: 'top 2 accounts by revenue per region including hidden regions and single-row partition',
                expected_columns: ['region', 'account_name', 'revenue'],
                expected_rows: [
                  { region: 'AMER', account_name: 'North', revenue: 2100 },
                  { region: 'AMER', account_name: 'Oak', revenue: 1850 },
                  { region: 'APAC', account_name: 'Zenith', revenue: 1500 },
                  { region: 'APAC', account_name: 'Boreal', revenue: 1200 },
                  { region: 'EMEA', account_name: 'Delta', revenue: 1500 },
                  { region: 'EMEA', account_name: 'Echo', revenue: 1100 },
                  { region: 'LATAM', account_name: 'Andes', revenue: 500 },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  },
  ...V3_EXERCISE_CATALOG,
];

export const SERVER_EXERCISE_BY_ID: ReadonlyMap<string, ExerciseDefinition> =
  new Map(
    SERVER_EXERCISE_CATALOG.map((exercise) => [exercise.exerciseId, exercise]),
  );
