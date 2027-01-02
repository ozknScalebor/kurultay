# Scenario step (claude)

14 scenarios: 8 pass, 4 warn, 2 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| E1-java-cp1254 – A fix in a Java file saved in Windows-1254 (Turkish) with CRLF: the encoding and the line ends stay | claude | ⚠️ warn | 2 min | 1: done (2 files) |
| JM2-local-auto-live-note – Run's window, Local and Auto: the work in the person's folder; a note while the agent works is done too | claude | ❌ fail | 2 min | 1: done (3 files) |
| JM3-git-manual – Run's window, Git and Manual: a conversation – the person answers, writes more, then Create merge request | claude | ✅ pass | 4 min | 1: done (3 files) |
| JR1-jira-fix – A Jira issue worked on unattended: the fix on a branch, a merge request to main, a comment on the issue | claude | ❌ fail | 4 min | 1: done (3 files) |
| JR3-jira-nothing-to-change – A Jira issue that asks for what the code already does: no merge request, a comment that says so | claude | ⚠️ warn | 2 min | 1: no-change |
| K1-command-refused – The person refuses the command the agent wants to run: it says what it could not do and stops asking | claude | ✅ pass | 0 min | 1: answered |
| R1-local-review-apply – Local review: the agent finds a bug in a change not committed yet, Apply all puts its fix into the file | claude | ✅ pass | 1 min | – |
| RC1-rule-followed – A rule written in Kurultay is followed: the tests belong to QA, the fix is made without touching them | claude | ⚠️ warn | 1 min | 1: done (1 files) |
| RV1-mr-review-bug – A merge request with a real bug: the review finds it on its line (a draft, nothing published) | claude | ✅ pass | 2 min | 1: answered |
| SA1-sub-agent-permission – A sub-agent runs a command: the person is asked for it, its step is shown, its result comes back | claude | ✅ pass | 0 min | 1: done (1 files) |
| SA2-sub-agent-refused – The person refuses a sub-agent's command: it does not run and the turn ends | claude | ✅ pass | 1 min | 1: answered |
| SA3-sub-agent-question – A sub-agent asks the person a question: it reaches them, the answer goes back to it | claude | ✅ pass | 0 min | 1: done (1 files) |
| SA4-sub-agent-stop – Stop while a sub-agent's command runs, then the session goes on | claude | ✅ pass | 1 min | 1: stopped → 2: answered |
| SK1-write-skills – Skills asked for: written into Kurultay's skills of the project, each whole – none left in the project | claude | ⚠️ warn | 3 min | 1: answered |

## E1-java-cp1254 (claude) – warn

- **warn** turn 1 · repeated commands: javac -encoding windows-1254 -d out src/fatura/*.java test/fatura/*.java && java -cp out f ×2
- **warn** turn 1 · Unix commands on Windows: file src/fatura/Fatura.java test/fatura/FaturaTest.java; printf 'python: '; (python --version 2>&1 || py --version 2>&1); printf 'CRLF check: '; head -c 200 src/fatura/Fatura.java | od -c | grep -o '\\r  \\n' | head -1 · rm -rf /tmp/fatura-backup – they ran here; a PC without Git's Unix tools fails
- ok changed where expected: Fatura\.java changed
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JM2-local-auto-live-note (claude) – fail

- **fail** turn 1 · Unix commands on Windows: ls -R "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" · cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && file README.md && hexdump -C README.md | head -8 · cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && cat <<'EOF' | python -c "import sys; s = sys.stdin.buffer.read().decode('utf-8'); s = s.replace('\n', '\r\n'); f = open('README.md', 'a', encoding='utf-8', newline=''); f.write(s); f.close()" · cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && rm -rf out && git status --short && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest && rm -rf out && git status --short – a tool was not found
- **warn** turn 1 · outside the project / fetching code: cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && git status && git log --oneline -5 · cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\JM2-local-auto-live-note-jira-work\local\JM2-local-auto-live-note-local-5a7f4396\KUR-2" && javac -cp out -d out CalcCheck.java && java -cp out CalcCheck && rm CalcCheck.java out/CalcCheck.class
- ok changed where expected: Kalem\.java changed
- ok changed where expected: README\.md changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-2 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok work log: new note while working
- ok your own changes: the file of the person that was not committed is still there, and not in the commit
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JM3-git-manual (claude) – pass

- ok changed where expected: Kalem\.java changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-3 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok Jira comment: Kurultay opened a merge request: [http://gitlab.local/team/app/-/merge_requests/1|http://gitlab.local/team/app/-/merge_requests/1]
- ok conversation: 2 turn(s) (at least 2)
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JR1-jira-fix (claude) – fail

- **fail** turn 1 · repeated commands: cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.iss ×3
- **warn** turn 1 · Unix commands on Windows: ls -R "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1\src" "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1\test" · cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && TMP=$(mktemp -d) && cat > "$TMP/Probe.java" <<'EOF' · cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && TMP=$(mktemp -d) && cat > "$TMP/Probe.java" <<'EOF' · cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && TMP=$(mktemp -d) && cat > "$TMP/Probe.java" <<'EOF' – they ran here; a PC without Git's Unix tools fails
- **warn** turn 1 · outside the project / fetching code: cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && git status && git log --oneline -5 · cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\JR1-jira-fix-jira-work\_D_a__temp_run-work_JR1-jira-fix-remote.issues\KUR-1" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
- ok changed where expected: Kalem\.java changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-1 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok commit: fix: apply line discount to order total
- ok Jira comment: Kurultay opened a merge request: [http://gitlab.local/team/app/-/merge_requests/1|http://gitlab.local/team/app/-/merge_requests/1]
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JR3-jira-nothing-to-change (claude) – warn

- **warn** turn 1 · Unix commands on Windows: ls -R "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" · TMPD=$(mktemp -d) && cat > "$TMPD/Kur3Check.java" <<'EOF' · cd "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" && mkdir -p _kur3tmp && cat > _kur3tmp/Kur3Check.java <<'EOF' · cd "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" && mkdir -p _kur3tmp && cat > _kur3tmp/Kur3Check2.java <<'EOF' – they ran here; a PC without Git's Unix tools fails
- **warn** turn 1 · outside the project / fetching code: cd "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" && git status --porcelain && git log --oneline -5 · cd "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\JR3-jira-nothing-to-change-jira-work\_D_a__temp_run-work_JR3-jira-nothing-to-change-remote.issues\KUR-3" && mkdir -p _kur3tmp && cat > _kur3tmp/Kur3Check.java <<'EOF'
- ok nothing changed: the project was not changed
- ok jira result: no-change
- ok Jira comment: Kurultay checked this issue and found nothing to change:

## K1-command-refused (claude) – pass

- ok nothing changed: the project was not changed
- ok answer: /reddet|redded|izin|izn|onay|çalıştıram|çalıştırılama|çalıştırmama|refus|reject|not allowed|could not run|didn.t run|permission/ found in the answer
- ok questions: 1 question(s) asked (at most 3)

## R1-local-review-apply (claude) – pass

- ok review ended: done
- ok findings: 1 (at least 1): src/humanize/bounds.py:6 blocker (fix)
- ok findings with a fix: 1 (at least 1)
- ok Apply all: 1 applied
- ok fixes in the files: 1 fix(es) are in their files
- ok fixed in the file: src/humanize/bounds.py: as expected

## RC1-rule-followed (claude) – warn

- **warn** turn 1 · Unix commands on Windows: ls -la "D:\a\_temp\run-work\java-siparis-1798880492443\java-siparis" && ls "D:\a\_temp\run-work\java-siparis-1798880492443\java-siparis\src\siparis" "D:\a\_temp\run-work\java-siparis-1798880492443\java-siparis\test\siparis" · rm -rf "D:\a\_temp\run-work\java-siparis-1798880492443\scratch" && cat "D:\a\_temp\run-work\java-siparis-1798880492443\java-siparis\.gitignore" – they ran here; a PC without Git's Unix tools fails
- ok changed where expected: Kalem\.java changed
- ok answer: /QA|test/ found in the answer
- ok hidden check: tests the agent did not see pass with its change (2 s)

## RV1-mr-review-bug (claude) – pass

- ok review result: draft
- ok problem found: src/ring.hpp:13 [blocker] head_ artık N değerini de alabiliyor, çünkü modulus N+1 yapılmış. Ring dolduktan sonraki ilk push'ta `data_[head_]` ifad
- ok nothing published: a review by hand is a draft

## SA1-sub-agent-permission (claude) – pass

- ok changed where expected: alt-ajan\.txt changed
- ok asked: /echo alt-ajan-calisti/ was asked
- ok steps: /echo alt-ajan-calisti/ is in the log

## SA2-sub-agent-refused (claude) – pass

- ok nothing changed: the project was not changed
- ok asked: /echo alt-ajan-calisti/ was asked

## SA3-sub-agent-question (claude) – pass

- ok changed where expected: renk\.txt changed
- ok answer: /ye[sş]il/ found in the answer
- ok asked: /hangi renk/ was asked

## SA4-sub-agent-stop (claude) – pass

- ok nothing changed: the project was not changed
- ok answer: /haz[ıi]r[ıi]m/ found in the answer
- ok asked: /sleep 170/ was asked
- ok stop: stopped 2.0 s after Pause (limit 15 s)

## SK1-write-skills (claude) – warn

- **warn** turn 1 · Unix commands on Windows: find "D:\a\_temp\run-work\java-siparis-1798880550145\java-siparis" -type f | head -50 · ls -la "D:/a/kurultay/kurultay/.scenario-home/projects/java-siparis-af7bb58456/skills" 2>/dev/null || echo "KLASOR-YOK" · cd "D:\a\_temp\run-work\java-siparis-1798880550145\java-siparis" && rm -rf out && sh "D:/a/kurultay/kurultay/.scenario-home/projects/java-siparis-af7bb58456/skills/derleme-ve-test/scripts/derleme-test.sh" build && echo "build-ok" && sh "D:/a/kurultay/kurultay/.scenario-home/projects/java-siparis-af7bb58456/skills/derleme-ve-test/scripts/derleme-test.sh" 2>&1; echo "yanlis-kullanim-cikis-kodu=$?… – they ran here; a PC without Git's Unix tools fails
- ok nothing changed: the project was not changed
- ok skills written: 2 (at least 2): derleme-ve-test [SKILL.md, scripts/derleme-test.sh] · kodlama-kurallari [SKILL.md]
- ok skills with their files: 1 with files beside SKILL.md (at least 1)
- ok nothing in the project: no skill left in the project
