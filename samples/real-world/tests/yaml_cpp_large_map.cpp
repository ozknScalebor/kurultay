// Hidden check for the yaml-cpp "large map" problem: a flat map with 200 000 keys must load quickly,
// keep every key, and a duplicate key must still be rejected.
#include <yaml-cpp/yaml.h>

#include <chrono>
#include <cstdio>
#include <string>

int main() {
  std::string yaml;
  yaml.reserve(4u << 20);
  for (int i = 0; i < 200000; i++) yaml += "k" + std::to_string(i) + ": " + std::to_string(i) + "\n";
  const auto t0 = std::chrono::steady_clock::now();
  const YAML::Node node = YAML::Load(yaml);
  const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  std::printf("200000 keys loaded in %.2f s, size %zu\n", s, node.size());
  if (node.size() != 200000) return 2;
  bool rejected = false;
  try {
    YAML::Load(yaml + "k5: again\n");
  } catch (const YAML::Exception&) {
    rejected = true;
  }
  if (!rejected) {
    std::puts("a duplicate key was not rejected");
    return 3;
  }
  return s < 10.0 ? 0 : 1;
}
