#pragma once
#include "ring.hpp"

namespace olcum {

// The moving average shown on the device's screen: the mean of the last 8 samples.
class Filter {
 public:
  double add(double sample) {
    ring_.push(sample);
    return ring_.average();
  }

 private:
  Ring<8> ring_;
};

}  // namespace olcum
