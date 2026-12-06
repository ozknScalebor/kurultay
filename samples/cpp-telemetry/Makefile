# Without CMake: make test
CXX ?= g++
CXXFLAGS ?= -std=c++17 -Wall -Wextra -Wpedantic -g -O0
SRC := $(filter-out src/main.cpp,$(wildcard src/*.cpp))
TESTS := $(wildcard tests/*.cpp)

all: build/telemetry_demo build/telemetry_tests

build/telemetry_demo: $(SRC) src/main.cpp $(wildcard include/telemetry/*.hpp)
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -Iinclude $(SRC) src/main.cpp -o $@

build/telemetry_tests: $(SRC) $(TESTS) $(wildcard include/telemetry/*.hpp) tests/mini_test.hpp
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -Iinclude -Itests $(SRC) $(TESTS) -o $@

test: build/telemetry_tests
	./build/telemetry_tests

clean:
	rm -rf build

.PHONY: all test clean
