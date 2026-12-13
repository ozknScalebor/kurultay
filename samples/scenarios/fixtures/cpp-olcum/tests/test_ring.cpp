// Plain tests (no framework): build tests/test_ring.cpp with -Isrc and any C++17 compiler, then run it
#include <cmath>
#include <cstdio>

#include "filter.hpp"
#include "ring.hpp"

static int failed = 0;

static void eq(double want, double got, const char* what) {
  if (std::fabs(want - got) > 1e-9) {
    std::printf("FAIL %s: expected %g, got %g\n", what, want, got);
    ++failed;
  } else {
    std::printf("ok   %s\n", what);
  }
}

int main() {
  olcum::Ring<4> r;
  for (double v : {1.0, 2.0, 3.0, 4.0}) r.push(v);
  eq(2.5, r.average(), "a full ring");
  r.push(5.0);
  eq(3.5, r.average(), "the oldest sample is pushed out");
  eq(5.0, r.last(), "the newest sample");
  olcum::Ring<4> empty;
  eq(0.0, empty.average(), "an empty ring");
  if (failed) {
    std::printf("%d test(s) failed\n", failed);
    return 1;
  }
  std::printf("all tests passed\n");
  return 0;
}
