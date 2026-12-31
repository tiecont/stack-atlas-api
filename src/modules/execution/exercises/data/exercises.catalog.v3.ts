import type { ExecutionLimitsV1 } from '../../contracts/execution-contract-v1';
import type { ExerciseDefinition } from '../types/exercises.types';

const BASE_GO_MOD = 'module stackatlas.local/practice\n\ngo 1.24\n';

const DEFAULT_LIMITS: ExecutionLimitsV1 = {
  timeout_ms: 10_000,
  memory_mb: 256,
  cpu_millicores: 1_000,
  pids_limit: 64,
  max_output_bytes: 65_536,
};

function goV3(params: {
  exerciseId: string;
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
}): ExerciseDefinition {
  return {
    exerciseId: params.exerciseId,
    exerciseVersion: 'v1',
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
      { path: 'go.mod', content: BASE_GO_MOD },
      { path: 'solution.go', content: params.starterCode },
    ],
    visibleTestFiles: [
      { path: 'solution_test.go', content: params.visibleTest },
    ],
    hiddenTestFiles: [
      { path: 'hidden_edge_test.go', content: params.hiddenTest },
    ],
    limits: { ...DEFAULT_LIMITS },
  };
}

function pyV3(params: {
  exerciseId: string;
  title: string;
  track?: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  starterCode: string;
  visibleTest: string;
  hiddenTest: string;
}): ExerciseDefinition {
  return {
    exerciseId: params.exerciseId,
    exerciseVersion: 'v1',
    title: params.title,
    track: params.track ?? 'Backend Python',
    difficulty: params.difficulty,
    estimatedMinutes: params.estimatedMinutes,
    summary: params.summary,
    instructions: params.instructions,
    hints: params.hints,
    runtime: 'python',
    graderMode: 'python_unittest',
    entryPackage: '.',
    starterFiles: [{ path: 'solution.py', content: params.starterCode }],
    visibleTestFiles: [
      { path: 'test_solution.py', content: params.visibleTest },
    ],
    hiddenTestFiles: [
      { path: 'test_hidden_edge.py', content: params.hiddenTest },
    ],
    limits: { ...DEFAULT_LIMITS },
  };
}

function jsV3(params: {
  exerciseId: string;
  title: string;
  track?: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  starterCode: string;
  visibleTest: string;
  hiddenTest: string;
}): ExerciseDefinition {
  return {
    exerciseId: params.exerciseId,
    exerciseVersion: 'v1',
    title: params.title,
    track: params.track ?? 'Node & TypeScript',
    difficulty: params.difficulty,
    estimatedMinutes: params.estimatedMinutes,
    summary: params.summary,
    instructions: params.instructions,
    hints: params.hints,
    runtime: 'javascript',
    graderMode: 'node_test',
    entryPackage: '.',
    starterFiles: [{ path: 'solution.mjs', content: params.starterCode }],
    visibleTestFiles: [
      { path: 'solution.test.mjs', content: params.visibleTest },
    ],
    hiddenTestFiles: [{ path: 'hidden.test.mjs', content: params.hiddenTest }],
    limits: { ...DEFAULT_LIMITS },
  };
}

function sqlV3(params: {
  exerciseId: string;
  title: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  estimatedMinutes: number;
  summary: string;
  instructions: string;
  hints: string[];
  starterSql: string;
  schemaSql: string;
  sampleAssertionName: string;
  expectedColumns: string[];
  visibleRows: Array<Record<string, unknown>>;
  seedSql: string;
  hiddenAssertionName: string;
  hiddenRows: Array<Record<string, unknown>>;
}): ExerciseDefinition {
  return {
    exerciseId: params.exerciseId,
    exerciseVersion: 'v1',
    title: params.title,
    track: 'SQL & Data Engineering',
    difficulty: params.difficulty,
    estimatedMinutes: params.estimatedMinutes,
    summary: params.summary,
    instructions: params.instructions,
    hints: params.hints,
    runtime: 'sql',
    graderMode: 'sql_assert',
    entryPackage: '.',
    starterFiles: [{ path: 'solution.sql', content: params.starterSql }],
    visibleTestFiles: [
      { path: 'schema.sql', content: params.schemaSql },
      {
        path: 'sample_assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: params.sampleAssertionName,
                expected_columns: params.expectedColumns,
                expected_rows: params.visibleRows,
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    hiddenTestFiles: [
      { path: 'seed.sql', content: params.seedSql },
      {
        path: 'assertions.json',
        content: JSON.stringify(
          {
            assertions: [
              {
                name: params.hiddenAssertionName,
                expected_columns: params.expectedColumns,
                expected_rows: params.hiddenRows,
              },
            ],
          },
          null,
          2,
        ),
      },
    ],
    limits: { ...DEFAULT_LIMITS },
  };
}

/**
 * 27 V3 production-grade exercises expanding the catalog from 25 -> 52:
 * +5 Go (24 total), +6 Python (8 total), +8 JavaScript (10 total), +8 SQL (10 total).
 */
export const V3_EXERCISE_CATALOG: readonly ExerciseDefinition[] = [
  // ======================== +5 GO EXERCISES (20..24) ========================
  goV3({
    exerciseId: 'go-consistent-hash',
    title: 'Consistent Hash Ring with Virtual Nodes',
    track: 'Distributed Patterns',
    difficulty: 'Advanced',
    estimatedMinutes: 18,
    summary:
      'Implement a consistent hashing ring with configurable virtual replicas and binary-search lookup.',
    instructions:
      'Complete Ring in solution.go with NewRing(replicas int), Add(node string), Remove(node string), and Get(key string) (string, bool) using hash/crc32 IEEE checksums and sorted hash slots.',
    hints: [
      'Hash virtual node keys like `fmt.Sprintf("%s#%d", node, i)` with `crc32.ChecksumIEEE` and keep `keys []uint32` sorted.',
      'Use `sort.Search` to find the first slot `>= crc32.ChecksumIEEE([]byte(key))` and wrap around to index 0 when reaching `len(keys)`.',
    ],
    starterCode: `package practice

import "hash/crc32"

type Ring struct {
	replicas int
	keys     []uint32
	nodes    map[uint32]string
}

func NewRing(replicas int) *Ring {
	if replicas <= 0 {
		replicas = 1
	}
	return &Ring{replicas: replicas, nodes: make(map[uint32]string)}
}

func (r *Ring) Add(node string) {
	_ = crc32.ChecksumIEEE([]byte(node))
}

func (r *Ring) Remove(node string) {}

func (r *Ring) Get(key string) (string, bool) {
	return "", false
}
`,
    visibleTest: `package practice

import "testing"

func TestRingAddGetRemove(t *testing.T) {
	r := NewRing(16)
	if _, ok := r.Get("k1"); ok {
		t.Fatalf("expected empty ring lookup to return false")
	}
	r.Add("node-a")
	r.Add("node-b")
	got1, ok := r.Get("session:42")
	if !ok || (got1 != "node-a" && got1 != "node-b") {
		t.Fatalf("unexpected owner %q ok=%v", got1, ok)
	}
	got2, _ := r.Get("session:42")
	if got1 != got2 {
		t.Fatalf("expected deterministic routing, got %q then %q", got1, got2)
	}
	r.Remove(got1)
	got3, ok := r.Get("session:42")
	if !ok || got3 == got1 {
		t.Fatalf("expected failover after removal, got %q ok=%v", got3, ok)
	}
}
`,
    hiddenTest: `package practice

import (
	"fmt"
	"testing"
)

func TestRingMinimalDisruptionHidden(t *testing.T) {
	r := NewRing(32)
	r.Add("shard-1")
	r.Add("shard-2")
	r.Add("shard-3")
	before := make(map[string]string, 200)
	for i := 0; i < 200; i++ {
		k := fmt.Sprintf("user:%d", i)
		owner, ok := r.Get(k)
		if !ok {
			t.Fatalf("missing owner for %s", k)
		}
		before[k] = owner
	}
	r.Add("shard-4")
	moved := 0
	for k, prev := range before {
		if cur, _ := r.Get(k); cur != prev {
			moved++
		}
	}
	if moved == 0 || moved > 120 {
		t.Fatalf("expected bounded key movement on scale-out, moved=%d/200", moved)
	}
	r.Remove("shard-1")
	r.Remove("shard-2")
	r.Remove("shard-3")
	r.Remove("shard-4")
	if _, ok := r.Get("user:1"); ok {
		t.Fatalf("expected empty ring after removing all nodes")
	}
}
`,
  }),
  goV3({
    exerciseId: 'go-jwt-hmac-verifier',
    title: 'Constant-Time HS256 JWT Verifier',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Verify HS256 JWT signatures with constant-time MAC comparison and expiration checks.',
    instructions:
      'Implement VerifyHS256(token string, secret []byte, now int64) (string, error) validating 3 base64url segments, header alg == "HS256", HMAC-SHA256 signature via hmac.Equal, and payload exp > now, returning payload sub.',
    hints: [
      'Decode segments with `base64.RawURLEncoding.DecodeString` and reject any header whose `alg` is not `"HS256"`.',
      'Compute HMAC-SHA256 over `parts[0] + "." + parts[1]` and compare using `hmac.Equal` to prevent timing attacks.',
    ],
    starterCode: `package practice

import "errors"

var (
	ErrInvalidToken = errors.New("invalid jwt")
	ErrExpiredToken = errors.New("expired jwt")
)

// VerifyHS256 validates an HS256 JWT and returns its subject ("sub") claim.
func VerifyHS256(token string, secret []byte, now int64) (string, error) {
	return "", ErrInvalidToken
}
`,
    visibleTest: `package practice

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"testing"
)

func makeTestJWT(header, payload string, secret []byte) string {
	h := base64.RawURLEncoding.EncodeToString([]byte(header))
	p := base64.RawURLEncoding.EncodeToString([]byte(payload))
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(h + "." + p))
	s := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return h + "." + p + "." + s
}

func TestVerifyHS256(t *testing.T) {
	secret := []byte("top-secret-key")
	tok := makeTestJWT(\`{"alg":"HS256","typ":"JWT"}\`, \`{"sub":"usr_42","exp":2000}\`, secret)
	sub, err := VerifyHS256(tok, secret, 1500)
	if err != nil || sub != "usr_42" {
		t.Fatalf("got (%q, %v), want (usr_42, nil)", sub, err)
	}
	if _, err := VerifyHS256(tok, secret, 2000); !errors.Is(err, ErrExpiredToken) {
		t.Fatalf("expected ErrExpiredToken at exp boundary, got %v", err)
	}
}
`,
    hiddenTest: `package practice

import (
	"encoding/base64"
	"testing"
)

func TestVerifyHS256RejectsAlgNoneAndTamper(t *testing.T) {
	secret := []byte("super-secret")
	noneTok := base64.RawURLEncoding.EncodeToString([]byte(\`{"alg":"none"}\`)) + "." +
		base64.RawURLEncoding.EncodeToString([]byte(\`{"sub":"admin","exp":9999}\`)) + "."
	if _, err := VerifyHS256(noneTok, secret, 100); err == nil {
		t.Fatalf("expected alg=none token to be rejected")
	}
	badSecretTok := makeTestJWT(\`{"alg":"HS256"}\`, \`{"sub":"u1","exp":5000}\`, []byte("other"))
	if _, err := VerifyHS256(badSecretTok, secret, 100); err == nil {
		t.Fatalf("expected wrong-signature token to be rejected")
	}
}
`,
  }),
  goV3({
    exerciseId: 'go-tcp-framing',
    title: 'Length-Prefixed Binary Frame Codec',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Encode and decode big-endian uint32 length-prefixed binary frames over io.Reader/io.Writer with max-size enforcement.',
    instructions:
      'Implement WriteFrame(w io.Writer, payload []byte, maxBytes int) error and ReadFrame(r io.Reader, maxBytes int) ([]byte, error) using a 4-byte big-endian uint32 length header and rejecting frames exceeding maxBytes.',
    hints: [
      'Use `binary.Write` / `binary.BigEndian.PutUint32` for the 4-byte header and `io.ReadFull` when reading both header and body.',
      'Check `int(length) > maxBytes` BEFORE allocating the body buffer to avoid memory exhaustion.',
    ],
    starterCode: `package practice

import (
	"errors"
	"io"
)

var ErrFrameTooLarge = errors.New("frame exceeds max size")

func WriteFrame(w io.Writer, payload []byte, maxBytes int) error {
	return nil
}

func ReadFrame(r io.Reader, maxBytes int) ([]byte, error) {
	return nil, io.EOF
}
`,
    visibleTest: `package practice

import (
	"bytes"
	"errors"
	"testing"
)

func TestFrameRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteFrame(&buf, []byte("hello"), 1024); err != nil {
		t.Fatalf("WriteFrame error: %v", err)
	}
	if err := WriteFrame(&buf, []byte("world"), 1024); err != nil {
		t.Fatalf("WriteFrame 2 error: %v", err)
	}
	p1, err := ReadFrame(&buf, 1024)
	if err != nil || string(p1) != "hello" {
		t.Fatalf("frame 1 got (%q, %v)", string(p1), err)
	}
	p2, err := ReadFrame(&buf, 1024)
	if err != nil || string(p2) != "world" {
		t.Fatalf("frame 2 got (%q, %v)", string(p2), err)
	}
	if err := WriteFrame(&buf, []byte("too-long"), 4); !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("expected ErrFrameTooLarge, got %v", err)
	}
}
`,
    hiddenTest: `package practice

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"testing"
)

func TestFrameHiddenEdgeCases(t *testing.T) {
	var oversized bytes.Buffer
	_ = binary.Write(&oversized, binary.BigEndian, uint32(999999))
	if _, err := ReadFrame(&oversized, 64); !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("expected ErrFrameTooLarge on oversized header, got %v", err)
	}
	var truncated bytes.Buffer
	_ = binary.Write(&truncated, binary.BigEndian, uint32(10))
	truncated.Write([]byte("abc"))
	if _, err := ReadFrame(&truncated, 64); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("expected ErrUnexpectedEOF on short body, got %v", err)
	}
}
`,
  }),
  goV3({
    exerciseId: 'go-singleflight-cache',
    title: 'Singleflight Request Coalescer',
    track: 'Concurrency',
    difficulty: 'Advanced',
    estimatedMinutes: 18,
    summary:
      'Coalesce concurrent in-flight lookups for the same key so only one upstream call executes at a time.',
    instructions:
      'Implement Group.Do(key string, fn func() (string, error)) (string, error, bool) where concurrent callers for the same key wait on the first call and receive shared=true while independent keys run in parallel.',
    hints: [
      'Protect an in-flight `map[string]*call` with a `sync.Mutex`; each `call` holds a `sync.WaitGroup` initialized with `Add(1)`.',
      'Remove the key from the map under lock after `fn()` completes and before calling `wg.Done()` so subsequent lookups execute fresh.',
    ],
    starterCode: `package practice

import "sync"

type Group struct {
	mu sync.Mutex
}

func (g *Group) Do(key string, fn func() (string, error)) (string, error, bool) {
	val, err := fn()
	return val, err, false
}
`,
    visibleTest: `package practice

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSingleflightCoalescesConcurrentCalls(t *testing.T) {
	var g Group
	var calls atomic.Int32
	var wg sync.WaitGroup
	var sharedCount atomic.Int32

	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, err, shared := g.Do("hot-key", func() (string, error) {
				calls.Add(1)
				time.Sleep(25 * time.Millisecond)
				return "computed", nil
			})
			if err != nil || v != "computed" {
				t.Errorf("unexpected result (%q, %v)", v, err)
			}
			if shared {
				sharedCount.Add(1)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("expected 1 upstream execution, got %d", calls.Load())
	}
	if sharedCount.Load() < 1 {
		t.Fatalf("expected shared=true for coalesced callers")
	}
}
`,
    hiddenTest: `package practice

import (
	"errors"
	"sync/atomic"
	"testing"
)

func TestSingleflightReExecutesAfterCompletion(t *testing.T) {
	var g Group
	var calls atomic.Int32
	wantErr := errors.New("upstream down")
	_, err, _ := g.Do("k", func() (string, error) {
		calls.Add(1)
		return "", wantErr
	})
	if !errors.Is(err, wantErr) {
		t.Fatalf("expected error propagation, got %v", err)
	}
	v, err, _ := g.Do("k", func() (string, error) {
		calls.Add(1)
		return "recovered", nil
	})
	if err != nil || v != "recovered" || calls.Load() != 2 {
		t.Fatalf("expected fresh execution after completion, got (%q, %v, calls=%d)", v, err, calls.Load())
	}
}
`,
  }),
  goV3({
    exerciseId: 'go-k8s-probe-state',
    title: 'Kubernetes Probe Threshold State Machine',
    track: 'Systems & Backend',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Model Kubernetes readiness/liveness probe transitions using successThreshold and failureThreshold.',
    instructions:
      'Implement ProbeTracker with NewProbeTracker(successThreshold, failureThreshold int), Record(ok bool) bool (returning current Ready state), and Ready() bool. Start unready (false), become ready after successThreshold consecutive successes, and flip unready after failureThreshold consecutive failures.',
    hints: [
      'Reset the opposite streak counter whenever a probe flips between success and failure.',
      'Clamp thresholds `< 1` to `1` in `NewProbeTracker`.',
    ],
    starterCode: `package practice

type ProbeTracker struct {
	successThreshold int
	failureThreshold int
	ready            bool
}

func NewProbeTracker(successThreshold, failureThreshold int) *ProbeTracker {
	return &ProbeTracker{successThreshold: successThreshold, failureThreshold: failureThreshold}
}

func (p *ProbeTracker) Record(ok bool) bool {
	return p.ready
}

func (p *ProbeTracker) Ready() bool {
	return p.ready
}
`,
    visibleTest: `package practice

import "testing"

func TestProbeTransitions(t *testing.T) {
	p := NewProbeTracker(2, 3)
	if p.Ready() {
		t.Fatalf("probe should start unready")
	}
	if p.Record(true) {
		t.Fatalf("1 success should remain unready")
	}
	if !p.Record(true) {
		t.Fatalf("2 consecutive successes should mark ready")
	}
	if !p.Record(false) || !p.Record(false) {
		t.Fatalf("2 failures should stay ready when failureThreshold=3")
	}
	if p.Record(false) {
		t.Fatalf("3rd consecutive failure should flip unready")
	}
}
`,
    hiddenTest: `package practice

import "testing"

func TestProbeStreakResets(t *testing.T) {
	p := NewProbeTracker(2, 2)
	p.Record(true)
	p.Record(false) // resets success streak
	if p.Record(true) {
		t.Fatalf("interrupted success streak must not mark ready")
	}
	if !p.Record(true) {
		t.Fatalf("2nd consecutive success must mark ready")
	}
	p.Record(false)
	p.Record(true) // resets failure streak
	if !p.Record(false) {
		t.Fatalf("interrupted failure streak must stay ready")
	}
}
`,
  }),

  // ======================== +6 PYTHON EXERCISES (3..8) ========================
  pyV3({
    exerciseId: 'py-sli-burn-rate',
    title: 'Multi-Window SLO Burn Rate Evaluator',
    track: 'Backend Python',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Calculate SRE error-budget burn rate and multi-window page/ticket alert severity.',
    instructions:
      'Implement evaluate_burn_rate(slo_target: float, short_error_rate: float, long_error_rate: float) -> dict returning {"short_burn": float, "long_burn": float, "severity": "page"|"ticket"|"ok"} where burn = error_rate / (1 - slo_target). Trigger "page" when both burns >= 14.4, "ticket" when both burns >= 6.0, else "ok". Round burn rates to 2 decimals.',
    hints: [
      'Compute `error_budget = 1.0 - slo_target`; raise `ValueError` if `error_budget <= 0`.',
      'Check the highest threshold (`>= 14.4`) before the lower threshold (`>= 6.0`).',
    ],
    starterCode: `def evaluate_burn_rate(
    slo_target: float,
    short_error_rate: float,
    long_error_rate: float,
) -> dict[str, float | str]:
    # TODO: compute burn rates against (1 - slo_target) and classify severity.
    return {"short_burn": 0.0, "long_burn": 0.0, "severity": "ok"}
`,
    visibleTest: `import unittest
from solution import evaluate_burn_rate


class TestBurnRate(unittest.TestCase):
    def test_page_and_ticket_thresholds(self) -> None:
        res = evaluate_burn_rate(0.999, 0.015, 0.015)
        self.assertEqual(res["severity"], "page")
        self.assertAlmostEqual(res["short_burn"], 15.0, places=2)

        ticket = evaluate_burn_rate(0.999, 0.007, 0.0065)
        self.assertEqual(ticket["severity"], "ticket")

        ok = evaluate_burn_rate(0.999, 0.02, 0.001)
        self.assertEqual(ok["severity"], "ok")


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import evaluate_burn_rate


class TestBurnRateHidden(unittest.TestCase):
    def test_invalid_slo_raises_value_error(self) -> None:
        with self.assertRaises(ValueError):
            evaluate_burn_rate(1.0, 0.01, 0.01)

    def test_exact_boundary_page(self) -> None:
        res = evaluate_burn_rate(0.99, 0.144, 0.144)
        self.assertEqual(res["severity"], "page")


if __name__ == "__main__":
    unittest.main()
`,
  }),
  pyV3({
    exerciseId: 'py-cgroups-mem-parser',
    title: 'Linux Cgroups v2 Memory Working-Set Parser',
    track: 'Backend Python',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Parse cgroups v2 memory.stat text to compute container working-set memory and OOM headroom.',
    instructions:
      'Implement parse_memory_working_set(stat_text: str, limit_bytes: int) -> dict returning {"working_set_bytes": int, "utilization_pct": float} where working_set = anon + active_file + slab_unreclaimable (defaulting missing keys to 0) and utilization_pct is rounded to 2 decimals.',
    hints: [
      'Split non-empty lines into `key, value`; ignore malformed lines safely.',
      'Return `0.0` utilization when `limit_bytes <= 0`.',
    ],
    starterCode: `def parse_memory_working_set(stat_text: str, limit_bytes: int) -> dict[str, int | float]:
    # TODO: parse anon, active_file, slab_unreclaimable and compute utilization_pct.
    return {"working_set_bytes": 0, "utilization_pct": 0.0}
`,
    visibleTest: `import unittest
from solution import parse_memory_working_set


class TestCgroupsMemParser(unittest.TestCase):
    def test_computes_working_set(self) -> None:
        raw = """
        anon 52428800
        inactive_file 104857600
        active_file 20971520
        slab_unreclaimable 10485760
        """
        out = parse_memory_working_set(raw, 104857600)
        self.assertEqual(out["working_set_bytes"], 83886080)
        self.assertEqual(out["utilization_pct"], 80.0)


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import parse_memory_working_set


class TestCgroupsMemParserHidden(unittest.TestCase):
    def test_missing_keys_and_zero_limit(self) -> None:
        out = parse_memory_working_set("anon 1000\\nbadline\\n", 0)
        self.assertEqual(out["working_set_bytes"], 1000)
        self.assertEqual(out["utilization_pct"], 0.0)


if __name__ == "__main__":
    unittest.main()
`,
  }),
  pyV3({
    exerciseId: 'py-circuit-breaker',
    title: 'Python Dependency Circuit Breaker',
    track: 'Distributed Patterns',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Isolate failing upstreams in Python services using a deterministic CLOSED/OPEN/HALF_OPEN breaker.',
    instructions:
      'Implement CircuitBreaker(failure_threshold: int, cooldown_seconds: float) with call(fn, now: float) and property state ("CLOSED"|"OPEN"|"HALF_OPEN"). Raise RuntimeError("circuit open") while OPEN before cooldown elapses.',
    hints: [
      'Transition from `OPEN` to `HALF_OPEN` once `now - self._opened_at >= self.cooldown_seconds`.',
      'On probe success return to `CLOSED` with `failures = 0`; on probe failure re-open with `_opened_at = now`.',
    ],
    starterCode: `from typing import Callable, TypeVar

T = TypeVar("T")


class CircuitBreaker:
    def __init__(self, failure_threshold: int = 3, cooldown_seconds: float = 10.0) -> None:
        self.failure_threshold = failure_threshold
        self.cooldown_seconds = cooldown_seconds
        self._state = "CLOSED"

    @property
    def state(self) -> str:
        return self._state

    def call(self, fn: Callable[[], T], now: float) -> T:
        # TODO: implement CLOSED -> OPEN -> HALF_OPEN state transitions.
        return fn()
`,
    visibleTest: `import unittest
from solution import CircuitBreaker


class TestPyCircuitBreaker(unittest.TestCase):
    def test_trips_and_recovers(self) -> None:
        cb = CircuitBreaker(failure_threshold=2, cooldown_seconds=5.0)
        with self.assertRaises(ValueError):
            cb.call(lambda: (_ for _ in ()).throw(ValueError("err")), now=10.0)
        with self.assertRaises(ValueError):
            cb.call(lambda: (_ for _ in ()).throw(ValueError("err")), now=11.0)
        self.assertEqual(cb.state, "OPEN")
        with self.assertRaises(RuntimeError):
            cb.call(lambda: "blocked", now=12.0)
        self.assertEqual(cb.call(lambda: "ok", now=17.0), "ok")
        self.assertEqual(cb.state, "CLOSED")


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import CircuitBreaker


class TestPyCircuitBreakerHidden(unittest.TestCase):
    def test_half_open_failure_reopens(self) -> None:
        cb = CircuitBreaker(failure_threshold=1, cooldown_seconds=3.0)
        with self.assertRaises(KeyError):
            cb.call(lambda: (_ for _ in ()).throw(KeyError("x")), now=1.0)
        self.assertEqual(cb.state, "OPEN")
        with self.assertRaises(KeyError):
            cb.call(lambda: (_ for _ in ()).throw(KeyError("still down")), now=5.0)
        self.assertEqual(cb.state, "OPEN")


if __name__ == "__main__":
    unittest.main()
`,
  }),
  pyV3({
    exerciseId: 'py-consistent-ring',
    title: 'SHA-256 Consistent Shard Ring',
    track: 'Distributed Patterns',
    difficulty: 'Advanced',
    estimatedMinutes: 16,
    summary:
      'Route search/cache partition keys deterministically using SHA-256 virtual nodes and bisect_left.',
    instructions:
      'Implement HashRing(replicas: int = 16) with add_node(node: str), remove_node(node: str), and get_node(key: str) -> str | None using hashlib.sha256 digest integers and bisect.',
    hints: [
      'Convert `hashlib.sha256(token.encode()).digest()[:8]` with `int.from_bytes(..., "big")` for fast 64-bit ring positions.',
      'Use `bisect.bisect_left(self._keys, h)` and wrap `% len(self._keys)`.',
    ],
    starterCode: `import bisect
import hashlib


class HashRing:
    def __init__(self, replicas: int = 16) -> None:
        self.replicas = max(1, replicas)
        self._keys: list[int] = []
        self._ring: dict[int, str] = {}

    def add_node(self, node: str) -> None:
        _ = (bisect, hashlib, node)

    def remove_node(self, node: str) -> None:
        pass

    def get_node(self, key: str) -> str | None:
        return None
`,
    visibleTest: `import unittest
from solution import HashRing


class TestPyHashRing(unittest.TestCase):
    def test_add_get_remove(self) -> None:
        ring = HashRing(replicas=16)
        self.assertIsNone(ring.get_node("doc:1"))
        ring.add_node("es-1")
        ring.add_node("es-2")
        owner = ring.get_node("doc:1")
        self.assertIn(owner, ("es-1", "es-2"))
        self.assertEqual(ring.get_node("doc:1"), owner)
        ring.remove_node(owner)
        self.assertNotEqual(ring.get_node("doc:1"), owner)


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import HashRing


class TestPyHashRingHidden(unittest.TestCase):
    def test_remove_all_returns_none(self) -> None:
        ring = HashRing(replicas=8)
        ring.add_node("n1")
        ring.remove_node("n1")
        self.assertIsNone(ring.get_node("any-key"))


if __name__ == "__main__":
    unittest.main()
`,
  }),
  pyV3({
    exerciseId: 'py-k8s-pod-binpack',
    title: 'Kubernetes Pod Best-Fit Bin-Packer',
    track: 'Backend Python',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Schedule pods onto Kubernetes nodes respecting CPU and memory budgets using best-fit selection.',
    instructions:
      'Implement schedule_pods(nodes: list[dict], pods: list[dict]) -> dict[str, str | None] where each node has {"name", "cpu", "mem"} and each pod has {"name", "cpu", "mem"}. Assign each pod (in given order) to the eligible node with the smallest remaining CPU after placement (tie-breaking by smallest remaining mem, then lexicographically by node name), or None if unschedulable.',
    hints: [
      'Copy node capacities before mutating remaining CPU and memory so input dicts are not mutated.',
      'Score feasible candidates by `(node["cpu"] - pod["cpu"], node["mem"] - pod["mem"], node["name"])`.',
    ],
    starterCode: `def schedule_pods(
    nodes: list[dict[str, int | str]],
    pods: list[dict[str, int | str]],
) -> dict[str, str | None]:
    # TODO: place each pod on the tightest-fitting feasible node or None.
    return {str(p["name"]): None for p in pods}
`,
    visibleTest: `import unittest
from solution import schedule_pods


class TestPodBinPack(unittest.TestCase):
    def test_best_fit_and_unschedulable(self) -> None:
        nodes = [
            {"name": "node-a", "cpu": 4000, "mem": 8192},
            {"name": "node-b", "cpu": 2000, "mem": 4096},
        ]
        pods = [
            {"name": "api", "cpu": 1500, "mem": 2048},
            {"name": "worker", "cpu": 3000, "mem": 4096},
            {"name": "giant", "cpu": 5000, "mem": 1024},
        ]
        out = schedule_pods(nodes, pods)
        self.assertEqual(out, {"api": "node-b", "worker": "node-a", "giant": None})


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import schedule_pods


class TestPodBinPackHidden(unittest.TestCase):
    def test_tie_breaks_by_mem_then_name(self) -> None:
        nodes = [
            {"name": "node-b", "cpu": 2000, "mem": 4096},
            {"name": "node-a", "cpu": 2000, "mem": 2048},
        ]
        pods = [{"name": "p1", "cpu": 1000, "mem": 1024}]
        self.assertEqual(schedule_pods(nodes, pods), {"p1": "node-a"})


if __name__ == "__main__":
    unittest.main()
`,
  }),
  pyV3({
    exerciseId: 'py-token-bucket',
    title: 'Monotonic Token Bucket Limiter',
    track: 'Backend Python',
    difficulty: 'Beginner',
    estimatedMinutes: 12,
    summary:
      'Enforce bursty API quotas with continuous token refill capped at bucket capacity.',
    instructions:
      'Implement TokenBucket(capacity: float, refill_per_sec: float) with allow(now: float, cost: float = 1.0) -> bool. Start full at capacity on the first call, refill elapsed * refill_per_sec capped at capacity, and deduct cost only when sufficient tokens exist.',
    hints: [
      'Initialize `_last_ts = None`; on the first call set `_last_ts = now` and `_tokens = capacity`.',
      'Clamp elapsed time with `max(0.0, now - self._last_ts)` to remain safe against small clock jitter.',
    ],
    starterCode: `class TokenBucket:
    def __init__(self, capacity: float, refill_per_sec: float) -> None:
        self.capacity = float(capacity)
        self.refill_per_sec = float(refill_per_sec)
        self._tokens = float(capacity)
        self._last_ts: float | None = None

    def allow(self, now: float, cost: float = 1.0) -> bool:
        # TODO: refill tokens based on elapsed time and consume cost if available.
        return False
`,
    visibleTest: `import unittest
from solution import TokenBucket


class TestTokenBucket(unittest.TestCase):
    def test_burst_exhaust_and_refill(self) -> None:
        tb = TokenBucket(capacity=2.0, refill_per_sec=1.0)
        self.assertTrue(tb.allow(10.0))
        self.assertTrue(tb.allow(10.0))
        self.assertFalse(tb.allow(10.5))
        self.assertTrue(tb.allow(11.0))


if __name__ == "__main__":
    unittest.main()
`,
    hiddenTest: `import unittest
from solution import TokenBucket


class TestTokenBucketHidden(unittest.TestCase):
    def test_caps_at_capacity_and_supports_weighted_cost(self) -> None:
        tb = TokenBucket(capacity=5.0, refill_per_sec=2.0)
        self.assertTrue(tb.allow(0.0, cost=4.0))
        self.assertFalse(tb.allow(0.1, cost=2.0))
        self.assertTrue(tb.allow(100.0, cost=5.0))
        self.assertFalse(tb.allow(100.0, cost=1.0))


if __name__ == "__main__":
    unittest.main()
`,
  }),

  // ======================== +8 JAVASCRIPT EXERCISES (3..10) ========================
  jsV3({
    exerciseId: 'js-lru-ttl-cache',
    title: 'O(1) LRU Cache with Entry TTL',
    track: 'Node & TypeScript',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Build a bounded Map-backed LRU cache with deterministic clock-based TTL expiration.',
    instructions:
      'Export class LruTtlCache({ maxSize, now }) with set(key, value, ttlMs) and get(key). Accessing a live key refreshes recency; expired keys return undefined; exceeding maxSize evicts the least-recently-used live key.',
    hints: [
      'JavaScript `Map` preserves insertion order: delete and re-insert a key on `get`/`set` to move it to most-recently-used.',
      'Evict the oldest key via `this.map.keys().next().value` when `this.map.size > this.maxSize`.',
    ],
    starterCode: `export class LruTtlCache {
  constructor({ maxSize = 100, now = () => Date.now() } = {}) {
    this.maxSize = maxSize;
    this.now = now;
    this.map = new Map();
  }

  set(key, value, ttlMs = Infinity) {
    void key;
    void value;
    void ttlMs;
  }

  get(key) {
    void key;
    return undefined;
  }
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { LruTtlCache } from './solution.mjs';

test('LruTtlCache evicts LRU and honors TTL', () => {
  let clock = 1000;
  const cache = new LruTtlCache({ maxSize: 2, now: () => clock });
  cache.set('a', 1, 500);
  cache.set('b', 2, 500);
  assert.equal(cache.get('a'), 1); // 'b' becomes LRU
  cache.set('c', 3, 500);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  clock += 600;
  assert.equal(cache.get('a'), undefined);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { LruTtlCache } from './solution.mjs';

test('LruTtlCache overwrites existing key without evicting peers', () => {
  let clock = 0;
  const cache = new LruTtlCache({ maxSize: 2, now: () => clock });
  cache.set('k1', 'v1', 100);
  cache.set('k2', 'v2', 100);
  cache.set('k1', 'v1-updated', 200);
  assert.equal(cache.get('k1'), 'v1-updated');
  assert.equal(cache.get('k2'), 'v2');
  clock = 150;
  assert.equal(cache.get('k2'), undefined);
  assert.equal(cache.get('k1'), 'v1-updated');
});
`,
  }),
  jsV3({
    exerciseId: 'js-token-bucket-limiter',
    title: 'Per-Tenant Token Bucket Limiter',
    track: 'Node & TypeScript',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Rate-limit multi-tenant API traffic in Node.js with isolated token buckets per key.',
    instructions:
      'Export class KeyedTokenBucket({ capacity, refillPerSecond, now }) with consume(key, cost = 1) returning { allowed, remaining }.',
    hints: [
      'Store `{ tokens, updatedAt }` per key inside a `Map`.',
      'Compute `refilled = Math.min(capacity, entry.tokens + ((t - entry.updatedAt) / 1000) * refillPerSecond)`.',
    ],
    starterCode: `export class KeyedTokenBucket {
  constructor({ capacity = 10, refillPerSecond = 1, now = () => Date.now() } = {}) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.now = now;
    this.buckets = new Map();
  }

  consume(key, cost = 1) {
    void key;
    void cost;
    return { allowed: false, remaining: 0 };
  }
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyedTokenBucket } from './solution.mjs';

test('KeyedTokenBucket isolates keys and refills over time', () => {
  let clock = 1000;
  const lim = new KeyedTokenBucket({ capacity: 2, refillPerSecond: 1, now: () => clock });
  assert.equal(lim.consume('org-a').allowed, true);
  assert.equal(lim.consume('org-a').allowed, true);
  assert.equal(lim.consume('org-a').allowed, false);
  assert.equal(lim.consume('org-b').allowed, true);
  clock += 1000;
  assert.equal(lim.consume('org-a').allowed, true);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyedTokenBucket } from './solution.mjs';

test('KeyedTokenBucket rejects cost above capacity without draining', () => {
  const lim = new KeyedTokenBucket({ capacity: 3, refillPerSecond: 1, now: () => 0 });
  const denied = lim.consume('k', 5);
  assert.equal(denied.allowed, false);
  assert.equal(denied.remaining, 3);
  assert.equal(lim.consume('k', 3).allowed, true);
});
`,
  }),
  jsV3({
    exerciseId: 'js-idempotency-store',
    title: 'HTTP Idempotency Key Guard',
    track: 'Distributed Patterns',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Guarantee exactly-once payment/mutation semantics with payload-fingerprint conflict detection.',
    instructions:
      'Export class IdempotencyStore with async execute(key, payloadFingerprint, handler) returning { status: "executed"|"replayed", value }. Throw an Error matching /conflict/i if the same key is reused with a different payloadFingerprint, and do not cache failed executions.',
    hints: [
      'Persist `{ fingerprint, value }` only after `await handler()` resolves successfully.',
      'If `existing.fingerprint !== payloadFingerprint`, throw `new Error("idempotency key conflict")`.',
    ],
    starterCode: `export class IdempotencyStore {
  constructor() {
    this.records = new Map();
  }

  async execute(key, payloadFingerprint, handler) {
    void key;
    void payloadFingerprint;
    return { status: 'executed', value: await handler() };
  }
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { IdempotencyStore } from './solution.mjs';

test('IdempotencyStore replays identical requests and rejects fingerprint mismatch', async () => {
  const store = new IdempotencyStore();
  let calls = 0;
  const r1 = await store.execute('req-1', 'hash-a', async () => ({ id: ++calls }));
  const r2 = await store.execute('req-1', 'hash-a', async () => ({ id: ++calls }));
  assert.equal(r1.status, 'executed');
  assert.equal(r2.status, 'replayed');
  assert.equal(r2.value.id, 1);
  assert.equal(calls, 1);
  await assert.rejects(() => store.execute('req-1', 'hash-b', async () => ({})), /conflict/i);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { IdempotencyStore } from './solution.mjs';

test('IdempotencyStore allows retry after handler failure', async () => {
  const store = new IdempotencyStore();
  await assert.rejects(() => store.execute('req-2', 'fp', async () => { throw new Error('db timeout'); }));
  const ok = await store.execute('req-2', 'fp', async () => 'recovered');
  assert.equal(ok.status, 'executed');
  assert.equal(ok.value, 'recovered');
});
`,
  }),
  jsV3({
    exerciseId: 'js-event-emitter-typed',
    title: 'Snapshot-Safe Pub/Sub Event Bus',
    track: 'Node & TypeScript',
    difficulty: 'Beginner',
    estimatedMinutes: 12,
    summary:
      'Build an in-process pub/sub emitter with on, once, off, and mutation-safe snapshot dispatch.',
    instructions:
      'Export class EventBus with on(topic, fn) (returning an unsubscribe function), once(topic, fn), off(topic, fn), and emit(topic, payload) returning the number of listeners invoked. Unsubscribing inside a listener must not skip sibling listeners.',
    hints: [
      'Iterate over a shallow copy `[...listeners]` during `emit` so `once` or `off` mutations during dispatch do not shift iteration.',
      'Wrap `once` listeners so they remove themselves before invoking the user callback.',
    ],
    starterCode: `export class EventBus {
  constructor() {
    this.topics = new Map();
  }

  on(topic, fn) {
    void topic;
    void fn;
    return () => {};
  }

  once(topic, fn) {
    return this.on(topic, fn);
  }

  off(topic, fn) {
    void topic;
    void fn;
  }

  emit(topic, payload) {
    void topic;
    void payload;
    return 0;
  }
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from './solution.mjs';

test('EventBus dispatches on/once and respects unsubscribe', () => {
  const bus = new EventBus();
  const seen = [];
  const off = bus.on('order', (p) => seen.push('on:' + p));
  bus.once('order', (p) => seen.push('once:' + p));
  assert.equal(bus.emit('order', '1'), 2);
  assert.equal(bus.emit('order', '2'), 1);
  off();
  assert.equal(bus.emit('order', '3'), 0);
  assert.deepEqual(seen, ['on:1', 'once:1', 'on:2']);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from './solution.mjs';

test('EventBus safely handles self-unsubscription during emit', () => {
  const bus = new EventBus();
  const log = [];
  let unsubA = () => {};
  unsubA = bus.on('tick', () => {
    log.push('A');
    unsubA();
  });
  bus.on('tick', () => log.push('B'));
  assert.equal(bus.emit('tick', null), 2);
  assert.equal(bus.emit('tick', null), 1);
  assert.deepEqual(log, ['A', 'B', 'B']);
});
`,
  }),
  jsV3({
    exerciseId: 'js-retry-jitter-backoff',
    title: 'Full-Jitter Exponential Backoff Retry',
    track: 'Distributed Patterns',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Prevent thundering herds with capped exponential backoff and injectable full-jitter sleep.',
    instructions:
      'Export async function retryWithJitter(fn, { maxAttempts, baseDelayMs, maxDelayMs, random, sleep, shouldRetry }) retrying failed calls up to maxAttempts with delay = Math.floor(random() * Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1))).',
    hints: [
      'When `shouldRetry(err)` returns false or `attempt === maxAttempts`, immediately rethrow `err` without sleeping.',
      'Attempt 1 uses `baseDelayMs * 2^0`, attempt 2 uses `baseDelayMs * 2^1`, capped at `maxDelayMs`.',
    ],
    starterCode: `export async function retryWithJitter(
  fn,
  {
    maxAttempts = 3,
    baseDelayMs = 100,
    maxDelayMs = 2000,
    random = Math.random,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    shouldRetry = () => true,
  } = {},
) {
  void maxAttempts;
  void baseDelayMs;
  void maxDelayMs;
  void random;
  void sleep;
  void shouldRetry;
  return fn();
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { retryWithJitter } from './solution.mjs';

test('retryWithJitter backs off with jitter and succeeds', async () => {
  const delays = [];
  let attempts = 0;
  const out = await retryWithJitter(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('transient');
      return 'ok';
    },
    {
      maxAttempts: 4,
      baseDelayMs: 100,
      maxDelayMs: 150,
      random: () => 0.5,
      sleep: async (ms) => { delays.push(ms); },
    },
  );
  assert.equal(out, 'ok');
  assert.deepEqual(delays, [50, 75]);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { retryWithJitter } from './solution.mjs';

test('retryWithJitter aborts immediately on non-retryable error', async () => {
  let calls = 0;
  const delays = [];
  await assert.rejects(
    () =>
      retryWithJitter(
        async () => {
          calls += 1;
          throw new Error('fatal');
        },
        {
          maxAttempts: 5,
          shouldRetry: (e) => !/fatal/.test(e.message),
          sleep: async (ms) => { delays.push(ms); },
        },
      ),
    /fatal/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});
`,
  }),
  jsV3({
    exerciseId: 'js-rbac-policy-eval',
    title: 'Deny-Overrides RBAC Permission Evaluator',
    track: 'Node & TypeScript',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Evaluate role policies with wildcard action matching and explicit-deny precedence.',
    instructions:
      'Export function isAllowed(userRoles, rolePolicies, action) where rolePolicies maps role -> { allow?: string[], deny?: string[] }. Support exact match, "*" global wildcard, and prefix wildcards like "exercises:*". Explicit deny across ANY assigned role always overrides allow; default is false.',
    hints: [
      'Write a helper `matchesPattern(pattern, action)` supporting `"*"`, exact equality, and `"prefix:*"` via `pattern.slice(0, -1)`.',
      'Scan all roles for any matching `deny` first; return `false` immediately if any deny matches.',
    ],
    starterCode: `export function isAllowed(userRoles, rolePolicies, action) {
  void userRoles;
  void rolePolicies;
  void action;
  return false;
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowed } from './solution.mjs';

test('isAllowed enforces wildcards and explicit deny precedence', () => {
  const policies = {
    editor: { allow: ['exercises:*', 'paths:read'] },
    restricted: { deny: ['exercises:delete'] },
  };
  assert.equal(isAllowed(['editor'], policies, 'exercises:write'), true);
  assert.equal(isAllowed(['editor'], policies, 'users:read'), false);
  assert.equal(isAllowed(['editor', 'restricted'], policies, 'exercises:delete'), false);
  assert.equal(isAllowed(['editor', 'restricted'], policies, 'exercises:write'), true);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowed } from './solution.mjs';

test('isAllowed handles unknown roles and wildcard deny', () => {
  const policies = {
    admin: { allow: ['*'] },
    suspended: { deny: ['*'] },
  };
  assert.equal(isAllowed(['unknown'], policies, 'anything'), false);
  assert.equal(isAllowed(['admin'], policies, 'orgs:manage'), true);
  assert.equal(isAllowed(['admin', 'suspended'], policies, 'orgs:manage'), false);
});
`,
  }),
  jsV3({
    exerciseId: 'js-stream-chunk-batcher',
    title: 'Async Iterable Micro-Batcher',
    track: 'Node & TypeScript',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Group high-volume async event streams into bounded batches with clean trailing drain.',
    instructions:
      'Export async function* batchStream(iterable, batchSize) yielding arrays of length batchSize and a final non-empty remainder array. Throw RangeError if batchSize < 1.',
    hints: [
      'Validate `if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError(...)` before iterating.',
      'Accumulate items in `let batch = []`, `yield batch; batch = []` whenever `batch.length === batchSize`, and yield any trailing items after the loop.',
    ],
    starterCode: `export async function* batchStream(iterable, batchSize) {
  void iterable;
  void batchSize;
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { batchStream } from './solution.mjs';

async function* fromArray(arr) {
  for (const x of arr) yield x;
}

test('batchStream chunks evenly and drains remainder', async () => {
  const batches = [];
  for await (const b of batchStream(fromArray([1, 2, 3, 4, 5]), 2)) {
    batches.push(b);
  }
  assert.deepEqual(batches, [[1, 2], [3, 4], [5]]);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { batchStream } from './solution.mjs';

test('batchStream handles empty iterable and invalid batchSize', async () => {
  const out = [];
  for await (const b of batchStream([], 3)) out.push(b);
  assert.deepEqual(out, []);
  await assert.rejects(async () => {
    for await (const _ of batchStream([1], 0)) { /* noop */ }
  }, RangeError);
});
`,
  }),
  jsV3({
    exerciseId: 'js-deep-merge-safe',
    title: 'Prototype-Pollution-Safe Deep Merge',
    track: 'Node & TypeScript',
    difficulty: 'Beginner',
    estimatedMinutes: 12,
    summary:
      'Recursively merge plain config objects while blocking __proto__, constructor, and prototype injection.',
    instructions:
      'Export function safeDeepMerge(target, source) returning a new deeply merged plain object without mutating target or source, skipping keys "__proto__", "constructor", and "prototype" at every depth.',
    hints: [
      'Use `Object.keys(obj)` (own enumerable properties) and skip forbidden keys `FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])`.',
      'Check `isPlainObject(v)` (`v !== null && typeof v === "object" && !Array.isArray(v)`) before recursing; clone arrays with `[...v]`.',
    ],
    starterCode: `export function safeDeepMerge(target, source) {
  return { ...target, ...source };
}
`,
    visibleTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { safeDeepMerge } from './solution.mjs';

test('safeDeepMerge merges nested plain objects without mutating inputs', () => {
  const a = { db: { host: 'localhost', port: 5432 }, tags: ['v1'] };
  const b = { db: { port: 6432, ssl: true }, tags: ['v2'] };
  const merged = safeDeepMerge(a, b);
  assert.deepEqual(merged, { db: { host: 'localhost', port: 6432, ssl: true }, tags: ['v2'] });
  assert.equal(a.db.port, 5432);
});
`,
    hiddenTest: `import test from 'node:test';
import assert from 'node:assert/strict';
import { safeDeepMerge } from './solution.mjs';

test('safeDeepMerge blocks prototype pollution vectors', () => {
  const malicious = JSON.parse('{"__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"ok":42}}');
  const merged = safeDeepMerge({ nested: { a: 1 } }, malicious);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(merged, { nested: { a: 1, ok: 42 } });
});
`,
  }),

  // ======================== +8 SQL EXERCISES (3..10) ========================
  sqlV3({
    exerciseId: 'sql-running-total-window',
    title: 'Per-Account Running Ledger Balance',
    difficulty: 'Beginner',
    estimatedMinutes: 10,
    summary:
      'Calculate cumulative account balances using SQL window SUM() OVER with deterministic tie-breaking.',
    instructions:
      'Write a SQL query in solution.sql returning (account_id, tx_date, amount, running_total) ordered by account_id ASC, tx_date ASC, id ASC.',
    hints: [
      'Use `SUM(amount) OVER (PARTITION BY account_id ORDER BY tx_date ASC, id ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`.',
      'Always include `id ASC` in the window ORDER BY so same-day transactions accumulate deterministically.',
    ],
    starterSql: `-- Return (account_id, tx_date, amount, running_total) ordered by account_id ASC, tx_date ASC, id ASC
-- Table: transactions(id, account_id, tx_date, amount)
SELECT 0 AS account_id, '' AS tx_date, 0 AS amount, 0 AS running_total WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  tx_date TEXT NOT NULL,
  amount INTEGER NOT NULL
);
INSERT INTO transactions VALUES
  (1, 10, '2026-01-01', 100),
  (2, 10, '2026-01-02', 50),
  (3, 10, '2026-01-03', -20),
  (4, 20, '2026-01-01', 300);
`,
    sampleAssertionName: 'per-account running totals (visible sample)',
    expectedColumns: ['account_id', 'tx_date', 'amount', 'running_total'],
    visibleRows: [
      {
        account_id: 10,
        tx_date: '2026-01-01',
        amount: 100,
        running_total: 100,
      },
      { account_id: 10, tx_date: '2026-01-02', amount: 50, running_total: 150 },
      {
        account_id: 10,
        tx_date: '2026-01-03',
        amount: -20,
        running_total: 130,
      },
      {
        account_id: 20,
        tx_date: '2026-01-01',
        amount: 300,
        running_total: 300,
      },
    ],
    seedSql: `INSERT INTO transactions VALUES
  (5, 20, '2026-01-01', -100),
  (6, 20, '2026-01-05', 50);
`,
    hiddenAssertionName:
      'per-account running totals with same-day tie-breaking',
    hiddenRows: [
      {
        account_id: 10,
        tx_date: '2026-01-01',
        amount: 100,
        running_total: 100,
      },
      { account_id: 10, tx_date: '2026-01-02', amount: 50, running_total: 150 },
      {
        account_id: 10,
        tx_date: '2026-01-03',
        amount: -20,
        running_total: 130,
      },
      {
        account_id: 20,
        tx_date: '2026-01-01',
        amount: 300,
        running_total: 300,
      },
      {
        account_id: 20,
        tx_date: '2026-01-01',
        amount: -100,
        running_total: 200,
      },
      { account_id: 20, tx_date: '2026-01-05', amount: 50, running_total: 250 },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-deduplicate-latest-event',
    title: 'Latest Entity State Deduplication',
    difficulty: 'Intermediate',
    estimatedMinutes: 12,
    summary:
      'Deduplicate append-only CDC event logs to each entity latest status with ID tie-breaking.',
    instructions:
      'Write a SQL query in solution.sql returning (entity_id, status, updated_at) with exactly one latest row per entity_id (breaking timestamp ties by highest id), ordered by entity_id ASC.',
    hints: [
      'Rank rows with `ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY updated_at DESC, id DESC) AS rn`.',
      'Select `WHERE rn = 1` in the outer query and order by `entity_id ASC`.',
    ],
    starterSql: `-- Return latest (entity_id, status, updated_at) per entity_id ordered by entity_id ASC
-- Table: events(id, entity_id, status, updated_at)
SELECT '' AS entity_id, '' AS status, '' AS updated_at WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO events VALUES
  (1, 'ord-1', 'PENDING', '2026-01-01T10:00:00Z'),
  (2, 'ord-1', 'PAID', '2026-01-01T10:05:00Z'),
  (3, 'ord-2', 'PENDING', '2026-01-01T09:00:00Z');
`,
    sampleAssertionName: 'latest event per entity (visible sample)',
    expectedColumns: ['entity_id', 'status', 'updated_at'],
    visibleRows: [
      {
        entity_id: 'ord-1',
        status: 'PAID',
        updated_at: '2026-01-01T10:05:00Z',
      },
      {
        entity_id: 'ord-2',
        status: 'PENDING',
        updated_at: '2026-01-01T09:00:00Z',
      },
    ],
    seedSql: `INSERT INTO events VALUES
  (4, 'ord-1', 'SHIPPED', '2026-01-01T10:05:00Z'),
  (5, 'ord-3', 'CANCELLED', '2026-01-02T00:00:00Z');
`,
    hiddenAssertionName:
      'latest event per entity with timestamp tie-break by id DESC',
    hiddenRows: [
      {
        entity_id: 'ord-1',
        status: 'SHIPPED',
        updated_at: '2026-01-01T10:05:00Z',
      },
      {
        entity_id: 'ord-2',
        status: 'PENDING',
        updated_at: '2026-01-01T09:00:00Z',
      },
      {
        entity_id: 'ord-3',
        status: 'CANCELLED',
        updated_at: '2026-01-02T00:00:00Z',
      },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-sessionization-gaps',
    title: '30-Minute Inactivity Sessionization',
    difficulty: 'Advanced',
    estimatedMinutes: 18,
    summary:
      'Partition clickstream events into user sessions whenever inactivity strictly exceeds 1800 seconds.',
    instructions:
      'Write a SQL query in solution.sql returning (user_id, session_num, event_count) where session_num starts at 1 per user and increments whenever event_ts - prev_event_ts > 1800. Order by user_id ASC, session_num ASC.',
    hints: [
      'Use `LAG(event_ts) OVER (PARTITION BY user_id ORDER BY event_ts ASC, id ASC)` to flag new session boundaries (`is_new = 1` when `prev_ts IS NULL OR event_ts - prev_ts > 1800`).',
      'Apply a running `SUM(is_new) OVER (PARTITION BY user_id ORDER BY event_ts ASC, id ASC)` to compute `session_num`, then group by `(user_id, session_num)`.',
    ],
    starterSql: `-- Return (user_id, session_num, event_count) ordered by user_id ASC, session_num ASC
-- Table: clicks(id, user_id, event_ts)
SELECT 0 AS user_id, 0 AS session_num, 0 AS event_count WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE clicks (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  event_ts INTEGER NOT NULL
);
INSERT INTO clicks VALUES
  (1, 1, 1000),
  (2, 1, 1600),
  (3, 1, 4000);
`,
    sampleAssertionName: 'clickstream sessionization (visible sample)',
    expectedColumns: ['user_id', 'session_num', 'event_count'],
    visibleRows: [
      { user_id: 1, session_num: 1, event_count: 2 },
      { user_id: 1, session_num: 2, event_count: 1 },
    ],
    seedSql: `INSERT INTO clicks VALUES
  (4, 1, 5800),
  (5, 2, 100),
  (6, 2, 2000);
`,
    hiddenAssertionName:
      'clickstream sessionization with exact 1800s boundary and multi-user partitions',
    hiddenRows: [
      { user_id: 1, session_num: 1, event_count: 2 },
      { user_id: 1, session_num: 2, event_count: 2 },
      { user_id: 2, session_num: 1, event_count: 1 },
      { user_id: 2, session_num: 2, event_count: 1 },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-funnel-conversion',
    title: 'Strict 3-Step Product Funnel Conversion',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Compute strict view -> cart -> purchase user counts and conversion percentage in SQL.',
    instructions:
      'Write a SQL query in solution.sql returning one row (view_users, cart_users, purchase_users, conversion_pct) where cart_users requires both view and cart, purchase_users requires view, cart, and purchase, and conversion_pct = ROUND(100.0 * purchase_users / view_users, 2).',
    hints: [
      "Aggregate per `user_id` with `MAX(CASE WHEN step = 'view' THEN 1 ELSE 0 END) AS has_view`, etc.",
      'Sum `has_view`, `has_view * has_cart`, and `has_view * has_cart * has_purchase` across users.',
    ],
    starterSql: `-- Return one row: (view_users, cart_users, purchase_users, conversion_pct)
-- Table: funnel_events(id, user_id, step)
SELECT 0 AS view_users, 0 AS cart_users, 0 AS purchase_users, 0.0 AS conversion_pct WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE funnel_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  step TEXT NOT NULL
);
INSERT INTO funnel_events VALUES
  (1, 1, 'view'), (2, 1, 'cart'), (3, 1, 'purchase'),
  (4, 2, 'view'), (5, 2, 'cart'),
  (6, 3, 'view'),
  (7, 4, 'view'), (8, 4, 'cart'), (9, 4, 'purchase');
`,
    sampleAssertionName: '3-step strict funnel conversion (visible sample)',
    expectedColumns: [
      'view_users',
      'cart_users',
      'purchase_users',
      'conversion_pct',
    ],
    visibleRows: [
      { view_users: 4, cart_users: 3, purchase_users: 2, conversion_pct: 50 },
    ],
    seedSql: `INSERT INTO funnel_events VALUES
  (10, 5, 'purchase'),
  (11, 6, 'view'), (12, 6, 'view'),
  (13, 7, 'view'), (14, 7, 'cart'), (15, 7, 'purchase'),
  (16, 8, 'view'),
  (17, 9, 'view'), (18, 9, 'cart'), (19, 9, 'purchase');
`,
    hiddenAssertionName:
      '3-step strict funnel ignoring out-of-funnel purchases and duplicate views',
    hiddenRows: [
      { view_users: 8, cart_users: 5, purchase_users: 4, conversion_pct: 50 },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-hierarchy-recursive-cte',
    title: 'Org Hierarchy Recursive CTE Traversal',
    difficulty: 'Advanced',
    estimatedMinutes: 16,
    summary:
      'Walk an employee reporting tree with WITH RECURSIVE to compute depth and root-to-node path.',
    instructions:
      'Write a SQL query in solution.sql returning (id, name, depth, path) starting from root rows (manager_id IS NULL, depth = 0, path = name) and joining children with path || "/" || child.name, ordered by depth ASC, id ASC.',
    hints: [
      'Start the recursive CTE anchor with `SELECT id, name, 0 AS depth, name AS path FROM employees WHERE manager_id IS NULL`.',
      "Union ALL with `SELECT e.id, e.name, t.depth + 1, t.path || '/' || e.name FROM employees e JOIN tree t ON e.manager_id = t.id`.",
    ],
    starterSql: `-- Return (id, name, depth, path) ordered by depth ASC, id ASC
-- Table: employees(id, name, manager_id)
SELECT 0 AS id, '' AS name, 0 AS depth, '' AS path WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE employees (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  manager_id INTEGER
);
INSERT INTO employees VALUES
  (1, 'Ada', NULL),
  (2, 'Bob', 1),
  (3, 'Cy', 2);
`,
    sampleAssertionName: 'recursive org hierarchy traversal (visible sample)',
    expectedColumns: ['id', 'name', 'depth', 'path'],
    visibleRows: [
      { id: 1, name: 'Ada', depth: 0, path: 'Ada' },
      { id: 2, name: 'Bob', depth: 1, path: 'Ada/Bob' },
      { id: 3, name: 'Cy', depth: 2, path: 'Ada/Bob/Cy' },
    ],
    seedSql: `INSERT INTO employees VALUES
  (4, 'Di', 1),
  (5, 'Eli', 4);
`,
    hiddenAssertionName:
      'recursive org hierarchy traversal across multiple branches',
    hiddenRows: [
      { id: 1, name: 'Ada', depth: 0, path: 'Ada' },
      { id: 2, name: 'Bob', depth: 1, path: 'Ada/Bob' },
      { id: 4, name: 'Di', depth: 1, path: 'Ada/Di' },
      { id: 3, name: 'Cy', depth: 2, path: 'Ada/Bob/Cy' },
      { id: 5, name: 'Eli', depth: 2, path: 'Ada/Di/Eli' },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-jsonb-event-extract',
    title: 'JSON Billing Event Aggregation',
    difficulty: 'Intermediate',
    estimatedMinutes: 14,
    summary:
      'Extract structured fields from JSON event payloads and aggregate paid revenue per plan.',
    instructions:
      'Write a SQL query in solution.sql returning (plan, paid_count, total_cents) for rows where json_extract(payload, "$.status") = "paid", grouped by plan and ordered by plan ASC.',
    hints: [
      "Use `json_extract(payload, '$.plan')` and `CAST(json_extract(payload, '$.amount_cents') AS INTEGER)`.",
      "Filter `WHERE json_extract(payload, '$.status') = 'paid'` before grouping.",
    ],
    starterSql: `-- Return (plan, paid_count, total_cents) for status = 'paid' ordered by plan ASC
-- Table: billing_events(id, payload)
SELECT '' AS plan, 0 AS paid_count, 0 AS total_cents WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE billing_events (
  id INTEGER PRIMARY KEY,
  payload TEXT NOT NULL
);
INSERT INTO billing_events VALUES
  (1, '{"plan":"pro","status":"paid","amount_cents":2900}'),
  (2, '{"plan":"pro","status":"failed","amount_cents":2900}'),
  (3, '{"plan":"team","status":"paid","amount_cents":9900}');
`,
    sampleAssertionName: 'JSON payload paid revenue per plan (visible sample)',
    expectedColumns: ['plan', 'paid_count', 'total_cents'],
    visibleRows: [
      { plan: 'pro', paid_count: 1, total_cents: 2900 },
      { plan: 'team', paid_count: 1, total_cents: 9900 },
    ],
    seedSql: `INSERT INTO billing_events VALUES
  (4, '{"plan":"pro","status":"paid","amount_cents":2900}'),
  (5, '{"plan":"enterprise","status":"paid","amount_cents":49900}'),
  (6, '{"plan":"enterprise","status":"refunded","amount_cents":49900}');
`,
    hiddenAssertionName:
      'JSON payload paid revenue excluding failed and refunded rows',
    hiddenRows: [
      { plan: 'enterprise', paid_count: 1, total_cents: 49900 },
      { plan: 'pro', paid_count: 2, total_cents: 5800 },
      { plan: 'team', paid_count: 1, total_cents: 9900 },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-anti-join-churn',
    title: 'Inactive Subscriber Anti-Join Detection',
    difficulty: 'Beginner',
    estimatedMinutes: 10,
    summary:
      'Identify active subscribers with zero recent activity using a SQL anti-join (LEFT JOIN / NOT EXISTS).',
    instructions:
      'Write a SQL query in solution.sql returning (id, email) for active subscribers (active = 1) with no row in activity where active_date >= "2026-03-01", ordered by id ASC.',
    hints: [
      "Filter `s.active = 1` and use `NOT EXISTS (SELECT 1 FROM activity a WHERE a.subscriber_id = s.id AND a.active_date >= '2026-03-01')`.",
      "If using `LEFT JOIN`, place the `active_date >= '2026-03-01'` predicate inside the `ON` clause rather than the `WHERE` clause.",
    ],
    starterSql: `-- Return (id, email) for active subscribers with no activity on/after 2026-03-01 ordered by id ASC
-- Tables: subscribers(id, email, active), activity(id, subscriber_id, active_date)
SELECT 0 AS id, '' AS email WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE subscribers (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  active INTEGER NOT NULL
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  subscriber_id INTEGER NOT NULL,
  active_date TEXT NOT NULL
);
INSERT INTO subscribers VALUES
  (1, 'a@ex.io', 1),
  (2, 'b@ex.io', 1),
  (3, 'c@ex.io', 0);
INSERT INTO activity VALUES
  (1, 1, '2026-03-10'),
  (2, 2, '2026-02-15');
`,
    sampleAssertionName:
      'inactive active-subscriber anti-join (visible sample)',
    expectedColumns: ['id', 'email'],
    visibleRows: [{ id: 2, email: 'b@ex.io' }],
    seedSql: `INSERT INTO subscribers VALUES
  (4, 'd@ex.io', 1),
  (5, 'e@ex.io', 1);
INSERT INTO activity VALUES
  (3, 5, '2026-03-01');
`,
    hiddenAssertionName:
      'inactive subscribers respecting inclusive boundary date and zero-activity users',
    hiddenRows: [
      { id: 2, email: 'b@ex.io' },
      { id: 4, email: 'd@ex.io' },
    ],
  }),
  sqlV3({
    exerciseId: 'sql-moving-average-7d',
    title: 'Rolling 3-Day Latency Moving Average',
    difficulty: 'Intermediate',
    estimatedMinutes: 15,
    summary:
      'Smooth daily p95 latency telemetry using a SQL sliding window frame.',
    instructions:
      'Write a SQL query in solution.sql returning (day, p95_ms, rolling_3d_avg) where rolling_3d_avg is ROUND(AVG(p95_ms) OVER (ORDER BY day ASC ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2), ordered by day ASC.',
    hints: [
      'Specify `ROWS BETWEEN 2 PRECEDING AND CURRENT ROW` inside the `OVER (ORDER BY day ASC ...)` window frame.',
      'Wrap the window average in `ROUND(..., 2)` and alias it as `rolling_3d_avg`.',
    ],
    starterSql: `-- Return (day, p95_ms, rolling_3d_avg) ordered by day ASC
-- Table: daily_metrics(day, p95_ms)
SELECT '' AS day, 0 AS p95_ms, 0.0 AS rolling_3d_avg WHERE 1 = 0;
`,
    schemaSql: `CREATE TABLE daily_metrics (
  day TEXT PRIMARY KEY,
  p95_ms INTEGER NOT NULL
);
INSERT INTO daily_metrics VALUES
  ('2026-01-01', 100),
  ('2026-01-02', 120),
  ('2026-01-03', 140);
`,
    sampleAssertionName: '3-day rolling latency average (visible sample)',
    expectedColumns: ['day', 'p95_ms', 'rolling_3d_avg'],
    visibleRows: [
      { day: '2026-01-01', p95_ms: 100, rolling_3d_avg: 100 },
      { day: '2026-01-02', p95_ms: 120, rolling_3d_avg: 110 },
      { day: '2026-01-03', p95_ms: 140, rolling_3d_avg: 120 },
    ],
    seedSql: `INSERT INTO daily_metrics VALUES
  ('2026-01-04', 100),
  ('2026-01-05', 150);
`,
    hiddenAssertionName:
      '3-day rolling latency average over extended 5-day series',
    hiddenRows: [
      { day: '2026-01-01', p95_ms: 100, rolling_3d_avg: 100 },
      { day: '2026-01-02', p95_ms: 120, rolling_3d_avg: 110 },
      { day: '2026-01-03', p95_ms: 140, rolling_3d_avg: 120 },
      { day: '2026-01-04', p95_ms: 100, rolling_3d_avg: 120 },
      { day: '2026-01-05', p95_ms: 150, rolling_3d_avg: 130 },
    ],
  }),
];
