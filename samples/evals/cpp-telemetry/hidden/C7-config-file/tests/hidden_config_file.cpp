#include "mini_test.hpp"
#include <sstream>
#include <string>
#include "telemetry/config.hpp"

using namespace telemetry;

TEST(hidden_config_trims_and_strips_comments) {
    std::istringstream in("  # indented comment\n port = 8080   # service port\nname = Boiler room\r\nempty =\n\t threshold=\t75 \n");
    const auto cfg = parse_config(in);
    CHECK_EQ(cfg.size(), 4u);
    CHECK_EQ(cfg.at("port"), std::string("8080"));
    CHECK_EQ(config_int(cfg, "port", 0), 8080);
    CHECK_EQ(cfg.at("name"), std::string("Boiler room"));
    CHECK_EQ(cfg.at("empty"), std::string(""));
    CHECK_EQ(config_int(cfg, "threshold", 0), 75);
}
