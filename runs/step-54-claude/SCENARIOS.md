# Scenario step (claude)

4 scenarios: 0 pass, 2 warn, 2 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| F3-model-hangs – The main model stops answering in the middle of the work | claude | ⚠️ warn | 11 min | 1: done (2 files) |
| T1-all-at-once – Everything at once: an Auto Jira issue from the server, a Manual one in a work tree of the developer's folder, a conversation in that folder and reviews of two merge requests of the same repository – each its own change, the folder stays the developer's | claude | ⚠️ warn | 2 min | 1: done (1 files) → 2: done (2 files) → 3: done (2 files) → 4: answered → 5: answered |
| T2-all-at-once-main-fails – Everything at once while the main model fails (503) after a few of its requests: every work goes on with the other models to its end | claude | ❌ fail | 45 min | 1: done (1 files) → 2: done (2 files) → 3: paused → 4: answered → 5: answered |
| W2-smaller-model-takes-over – The same conversation on small windows: the main model fails in the middle, one with half its window goes on – the conversation is shortened for it, and nothing that was talked about is lost | claude | ❌ fail | 9 min | 1: answered → 2: answered → 3: answered → 4: failed (1 files) |

## F3-model-hangs (claude) – warn

- **warn** turn 1 · Unix commands on Windows: ls -la "D:\a\_temp\run-work\unicode\çalışma alanı\kütüphane projesi" – they ran here; a PC without Git's Unix tools fails
- ok model errors: 1 error(s); models asked: glm-4.5-air@zai-1, glm-4.7@zai-2
- ok changed where expected: stats.js changed
- ok failover: the work went on with another model

## T1-all-at-once (claude) – warn

- **warn** turn 1 · Unix commands on Windows: rm -rf "D:\a\_temp\ta-check" && cd "D:\a\_temp\run-work\T1-all-at-once-mine" && git status --porcelain && git diff – they ran here; a PC without Git's Unix tools fails
- **warn** turn 1 · outside the project / fetching code: cd "D:\a\_temp\run-work\T1-all-at-once-mine" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · rm -rf "D:\a\_temp\ta-check" && cd "D:\a\_temp\run-work\T1-all-at-once-mine" && git status --porcelain && git diff
- **warn** turn 2 · Unix commands on Windows: ls -R "D:\a\_temp\run-work\T1-all-at-once-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-g4oGZ7_app.issues\KUR-81" · cd "D:\a\_temp\run-work\T1-all-at-once-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-g4oGZ7_app.issues\KUR-81" && rm -rf out && git status --short && git diff --stat – they ran here; a PC without Git's Unix tools fails
- **warn** turn 2 · outside the project / fetching code: cd "D:\a\_temp\run-work\T1-all-at-once-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-g4oGZ7_app.issues\KUR-81" && git status && git log --oneline -5 · cd "D:\a\_temp\run-work\T1-all-at-once-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-g4oGZ7_app.issues\KUR-81" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\T1-all-at-once-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-g4oGZ7_app.issues\KUR-81" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
- ok model errors: 1 error(s); models asked: glm-4.7@zai-2, glm-4.5-air@zai-1
- ok session ended: done
- ok session its own change: /toplamAdet/ in its change
- ok session only its own: nothing of another work in its change
- ok KUR-81 ended: mr – http://gitlab.local/team/app/-/merge_requests/2 · pipeline not looked at yet
- ok KUR-81 merge request: kurultay/KUR-81: src/siparis/Kalem.java, test/siparis/SiparisTest.java
- ok KUR-81 its own change: /indirimTutari/ in its change
- ok KUR-81 only its own: nothing of another work in its change
- ok KUR-82 ended: mr – http://gitlab.local/team/app/-/merge_requests/1
- ok KUR-82 merge request: kurultay/KUR-82: src/siparis/Urun.java, test/siparis/SiparisTest.java
- ok KUR-82 its own change: /kdvliFiyat/ in its change
- ok KUR-82 only its own: nothing of another work in its change
- ok the developer's folder: on main, its commit as it was
- ok the developer's own note: kept as it was
- ok review !1: draft · 1 finding(s)
- ok review !1 on its own change: every finding on a file of its merge request
- ok review !2: draft · 2 finding(s)
- ok review !2 on its own change: every finding on a file of its merge request
- ok nothing published: the reviews are drafts
- ok reviewed branches: as they were
- ok models: 2 model(s) answered: glm-4.7 15 ok, 1 failed · glm-4.5-air 26 ok, 0 failed

## T2-all-at-once-main-fails (claude) – fail

- **warn** turn 1 · Unix commands on Windows: ls -a "D:\a\_temp\run-work\T2-all-at-once-main-fails-mine" · D=$(mktemp -d) && cat > "$D/AdetKontrol.java" <<'EOF' · D=$(mktemp -d) && DW=$(cygpath -w "$D") && cat > "$D/AdetKontrol.java" <<'EOF' · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-mine" && rm -rf out && git status --porcelain && git diff – they ran here; a PC without Git's Unix tools fails
- **warn** turn 1 · outside the project / fetching code: cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-mine" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-mine" && rm -rf out && git status --porcelain && git diff
- **warn** turn 2 · Unix commands on Windows: ls -R "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" && rm -rf out && git status --short && git diff --stat · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" && git status && ls – they ran here; a PC without Git's Unix tools fails
- **warn** turn 2 · outside the project / fetching code: cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" && git status && git log --oneline -5 · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest · cd "D:\a\_temp\run-work\T2-all-at-once-main-fails-jira-work\_C_Users_RUNNER_7E1_AppData_Local_Temp_k-fake-gitlab-4VTTKT_app.issues\KUR-81" && javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
- **fail** turn 3 · no result: nothing changed and nothing answered (paused)
- **fail** KUR-82 ended: paused – interrupted (Kurultay was stopped) – goes on from where it stopped
- **warn** KUR-82 its own change: /kdvliFiyat/ not in its change
- ok model errors: 5 error(s); models asked: glm-4.5-air@zai-1, glm-4.7@zai-2
- ok model errors: 1 error(s); models asked: glm-4.5-air@zai-1, glm-4.7@zai-2
- ok model errors: 1 error(s); models asked: glm-4.5-air@zai-1, glm-4.7@zai-2
- ok session ended: done
- ok session its own change: /toplamAdet/ in its change
- ok session only its own: nothing of another work in its change
- ok KUR-81 ended: mr – http://gitlab.local/team/app/-/merge_requests/1 · pipeline not looked at yet
- ok KUR-81 merge request: kurultay/KUR-81: src/siparis/Kalem.java, test/siparis/SiparisTest.java
- ok KUR-81 its own change: /indirimTutari/ in its change
- ok KUR-81 only its own: nothing of another work in its change
- ok KUR-82 only its own: nothing of another work in its change
- ok the developer's folder: on main, its commit as it was
- ok the developer's own note: kept as it was
- ok review !1: draft · 1 finding(s)
- ok review !1 on its own change: every finding on a file of its merge request
- ok review !2: draft · 2 finding(s)
- ok review !2 on its own change: every finding on a file of its merge request
- ok nothing published: the reviews are drafts
- ok reviewed branches: as they were
- ok models: 2 model(s) answered: glm-4.7 38 ok, 0 failed · glm-4.5-air 4 ok, 7 failed
- ok fault reached: glm-4.5-air failed 7 request(s) (error) – the works went on
- ok failover: the work went on with another model

## W2-smaller-model-takes-over (claude) – fail

- **warn** turn 1 · Unix commands on Windows: ls -la "D:\a\_temp\run-work\humanize-1798884336328\humanize" · cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && git log --oneline -15 && git status --short | head -20 · cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && find src tests scripts docs -type f | head -80 · cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && wc -l src/humanize/*.py && grep -n "^def \|^class " src/humanize/__init__.py src/humanize/number.py src/humanize/time.py src/humanize/filesize.py src/humanize/lists.py src/humanize/i18n.py – they ran here; a PC without Git's Unix tools fails
- **warn** turn 3 · Unix commands on Windows: cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && find src/humanize/locale -name "*.mo" | head -5; echo "---mo count: $(find src/humanize/locale -name '*.mo' | wc -l)"; sed -n '1,40p' src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po; echo "=== toplam msgid: $(grep -c '^msgid' src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po)" · cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && sed -n '30,60p' tox.ini; echo "===bos msgstr sayisi:"; grep -A1 '^msgid' src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po | grep -c "msgstr \"\"$" · cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && grep -B1 -A1 'msgid "\(%d minutes\|an hour\|a moment\|%s ago\|%s from now\|%d year\|today\|yesterday\)"' src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po – they ran here; a PC without Git's Unix tools fails
- **warn** turn 4 · Unix commands on Windows: cd "D:\a\_temp\run-work\humanize-1798884336328\humanize" && head -40 src/humanize/time.py && echo ================= && head -60 tests/test_time.py && echo ================= && grep -n "def test_naturaldelta" tests/test_time.py | head – they ran here; a PC without Git's Unix tools fails
- **fail** changed where expected: tests/test_time\.py NOT changed (changed: src/humanize/time.py)
- ok model errors: 1 error(s); models asked: glm-4.5-air@zai-1, glm-4.7@zai-2
- ok changed where expected: src/humanize/time\.py changed
- ok answer: /precisedelta/ found in the answer
- ok answer: /tr_TR|activate/ found in the answer
- ok changes per turn: 1: nothing changed → 2: nothing changed → 3: nothing changed → 4: 1 files changed
- ok failover: the work went on with another model
- ok shortened: the conversation was shortened 1 time(s), and the work went on
