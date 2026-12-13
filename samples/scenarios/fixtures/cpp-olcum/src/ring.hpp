#pragma once
#include <array>
#include <cstddef>

namespace olcum {

// The last N samples of a sensor: new ones push out the oldest.
template <std::size_t N>
class Ring {
 public:
  void push(double v) {
    data_[head_] = v;
    head_ = (head_ + 1) % N;
    if (count_ < N) ++count_;
  }

  std::size_t size() const { return count_; }
  bool full() const { return count_ == N; }

  // The mean of the samples kept (0 when there are none).
  double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;
  }

  // The newest sample.
  double last() const { return data_[(head_ + N - 1) % N]; }

 private:
  std::array<double, N> data_{};
  std::size_t head_ = 0;
  std::size_t count_ = 0;
};

}  // namespace olcum
