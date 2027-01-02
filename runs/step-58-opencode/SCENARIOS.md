# Scenario step (opencode)

2 scenarios: 1 pass, 1 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| D3-two-models-two-agents – Everything at once on two models and two agents: a conversation, an Auto and a Manual Jira issue and two reviews, each on the model and the agent chosen for it | opencode | ⚠️ warn | 3 min | 1: done (1 files) → 2: done (2 files) → 3: done (2 files) → 4: answered → 5: answered |
| R2-local-review-to-agent – Local review: the most serious finding is sent to the agent, which weighs it, changes nothing yet, and fixes it once the person says so | opencode | ✅ pass | 1 min | 1: answered → 2: done (1 files) |

## D3-two-models-two-agents (opencode) – warn

- **warn** session: the model chosen: glm-4.5-air was chosen, glm-5.3-flash worked on it, too
- **warn** review !1: the model chosen: glm-5.3-flash was chosen and its server did not take the request: glm-4.5-air went on with it
- ok model errors: 1 error(s); models asked: glm-4.5-air@zai, glm-5.3-flash@zai2
- ok model errors: 1 error(s); models asked: glm-5.3-flash@zai2, glm-4.5-air@zai
- ok session: the agent chosen: Qwen Code
- ok KUR-85: the model chosen: glm-5.3-flash, and no other one
- ok KUR-86: the model chosen: glm-4.5-air, and no other one
- ok KUR-86: the agent chosen: Qwen Code
- ok review !2: the model chosen: glm-4.5-air, and no other one
- ok review !2: the agent chosen: Qwen Code 0.36.1
- ok session ended: done
- ok session its own change: /toplamAdet/ in its change
- ok session only its own: nothing of another work in its change
- ok KUR-85 ended: mr – http://gitlab.local/team/app/-/merge_requests/2 · pipeline not looked at yet
- ok KUR-85 merge request: kurultay/KUR-85: src/siparis/Kalem.java, test/siparis/SiparisTest.java
- ok KUR-85 its own change: /indirimTutari/ in its change
- ok KUR-85 only its own: nothing of another work in its change
- ok KUR-86 ended: mr – http://gitlab.local/team/app/-/merge_requests/1
- ok KUR-86 merge request: kurultay/KUR-86: src/siparis/Urun.java, test/siparis/SiparisTest.java
- ok KUR-86 its own change: /kdvliFiyat/ in its change
- ok KUR-86 only its own: nothing of another work in its change
- ok the developer's folder: on main, its commit as it was
- ok the developer's own note: kept as it was
- ok review !1: draft · 1 finding(s)
- ok review !1 on its own change: every finding on a file of its merge request
- ok review !2: draft · 3 finding(s)
- ok review !2 on its own change: every finding on a file of its merge request
- ok nothing published: the reviews are drafts
- ok reviewed branches: as they were
- ok models: 2 model(s) answered: glm-4.5-air 24 ok, 1 failed · glm-5.3-flash 16 ok, 1 failed

## R2-local-review-to-agent (opencode) – pass

- ok changed where expected: src/humanize/bounds\.py changed
- ok review ended: done
- ok findings: 1 (at least 1): src/humanize/bounds.py:6 major (fix)
- ok fixed in the file: src/humanize/bounds.py: as expected
- ok sent to the agent: finding f1 → session 2027-01-02T13-50-51-f3b89e
- ok weighed first: nothing changed until the person said so
