# Ölçüm

The sensor filter of a device: a ring of the last samples and their moving average (header-only C++17).

Build and run the tests with any C++17 compiler (g++, clang++ or MSVC), for example:

    g++ -std=c++17 -Wall -Isrc tests/test_ring.cpp -o test_ring
    ./test_ring
