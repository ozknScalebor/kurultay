# Scenario step (omp)

3 scenarios: 1 pass, 2 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F3-model-hangs – The main model stops answering in the middle of the work | omp | ✅ pass | 6 min | 1: done (2 files) |
| X1-java-debug-flow – A bug hunt in Java: told, asked about, more told, then fixed with a test that runs | omp | ⚠️ warn | 3 min | 1: answered → 2: answered → 3: done (2 files) |
| X2-cpp-debug-flow – A bug hunt in C++: told, asked about, more told, then fixed with a test that runs | omp | ⚠️ warn | 1 min | 1: answered → 2: answered → 3: done (2 files) |

## F3-model-hangs (omp) – pass

- ok model errors: 1 error(s); models asked: glm-4.5-air@zai, minimaxai/minimax-m3.1-flash@nvidia
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model

## X1-java-debug-flow (omp) – warn

- **warn** turn 1 · Unix commands on Windows: T=$(mktemp -d) && cat > "$T/Repro.java" <<'EOF' – they ran here; a PC without Git's Unix tools fails
- **warn** turn 2 · Unix commands on Windows: T=$(mktemp -d) && cat > "$T/Repro.java" <<'EOF' – they ran here; a PC without Git's Unix tools fails
- **warn** turn 3 · Unix commands on Windows: javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest && echo "--- musterinin vakasi (ozet) ---" && T=$(mktemp -d) && cat > "$T/Repro.java" <<'EOF' – they ran here; a PC without Git's Unix tools fails
- ok changed where expected: Kalem\.java changed
- ok changed where expected: test/siparis/ changed
- ok answer: /indirimYuzde\s*/\s*100|tam ?say[ıi]|integer|int(eger)? (division|bölme)|/ ?100\.0|100\.0/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (2 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed

## X2-cpp-debug-flow (omp) – warn

- **warn** turn 1 · Unix commands on Windows: ls -R . | head -100 – they ran here; a PC without Git's Unix tools fails
- **warn** turn 3 · Unix commands on Windows: rm -f test_ring test_ring.exe && cat .gitignore – they ran here; a PC without Git's Unix tools fails
- ok changed where expected: ring\.hpp changed
- ok changed where expected: tests/ changed
- ok answer: /count_|size\(\)|N\b|kapasite|capacity|eleman sayısı|örnek sayısı/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (1 s)
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: 2 files changed
