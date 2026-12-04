Created the average CLI tool and its tests in the (previously empty) folder.

Files delivered (real project files):
- average.py — CLI that prints the mean of the numbers given as command-line arguments (`python3 average.py 1 2 3` → `2.0`). Uses argparse (`nargs="+"`), parses tokens as float, exits with status 2 and a usage error on stderr for non-numeric tokens (`not a number: 'abc'`) or missing arguments. Core logic exposed as importable `parse_numbers()` and `average()` functions.
- test_aver