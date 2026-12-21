# Scenario step (opencode)

2 scenarios: 2 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| T1-all-at-once – Everything at once: an Auto Jira issue from the server, a Manual one in a work tree of the developer's folder, a conversation in that folder and reviews of two merge requests of the same repository – each its own change, the folder stays the developer's | opencode | ✅ pass | 1 min | 1: done (1 files) → 2: done (1 files) → 3: done (2 files) → 4: answered → 5: answered |
| T2-all-at-once-main-fails – Everything at once while the main model fails (503) after a few of its requests: every work goes on with the other models to its end | opencode | ✅ pass | 1 min | 1: done (1 files) → 2: done (2 files) → 3: done (1 files) → 4: answered → 5: answered |

## T1-all-at-once (opencode) – pass

- ok model errors: 3 error(s); models asked: glm-4.5-air@zai-1, glm-5.3-flash@zai-2, glm-4.5@zai-3
- ok model errors: 2 error(s); models asked: glm-5.3-flash@zai-2, glm-4.5@zai-3
- ok model errors: 1 error(s); models asked: glm-4.5@zai-3, glm-4.5-air@zai-1
- ok session ended: done
- ok session its own change: /toplamAdet/ in its change
- ok session only its own: nothing of another work in its change
- ok KUR-81 ended: mr – http://gitlab.local/team/app/-/merge_requests/1 · pipeline not looked at yet
- ok KUR-81 merge request: kurultay/KUR-81: src/siparis/Kalem.java
- ok KUR-81 its own change: /indirimTutari/ in its change
- ok KUR-81 only its own: nothing of another work in its change
- ok KUR-82 ended: mr – http://gitlab.local/team/app/-/merge_requests/2 · pipeline not looked at yet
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
- ok models: 3 model(s) answered: glm-4.5 9 ok, 2 failed · glm-5.3-flash 10 ok, 2 failed · glm-4.5-air 14 ok, 2 failed

## T2-all-at-once-main-fails (opencode) – pass

- ok model errors: 2 error(s); models asked: glm-4.5@zai-3, glm-4.5-air@zai-1
- ok model errors: 4 error(s); models asked: glm-4.5-air@zai-1, glm-4.5@zai-3
- ok model errors: 1 error(s); models asked: glm-5.3-flash@zai-2, glm-4.5@zai-3
- ok session ended: done
- ok session its own change: /toplamAdet/ in its change
- ok session only its own: nothing of another work in its change
- ok KUR-81 ended: mr – http://gitlab.local/team/app/-/merge_requests/2 · pipeline not looked at yet
- ok KUR-81 merge request: kurultay/KUR-81: src/siparis/Kalem.java, test/siparis/SiparisTest.java
- ok KUR-81 its own change: /indirimTutari/ in its change
- ok KUR-81 only its own: nothing of another work in its change
- ok KUR-82 ended: mr – http://gitlab.local/team/app/-/merge_requests/1 · pipeline not looked at yet
- ok KUR-82 merge request: kurultay/KUR-82: src/siparis/Urun.java
- ok KUR-82 its own change: /kdvliFiyat/ in its change
- ok KUR-82 only its own: nothing of another work in its change
- ok the developer's folder: on main, its commit as it was
- ok the developer's own note: kept as it was
- ok review !1: draft · 1 finding(s)
- ok review !1 on its own change: every finding on a file of its merge request
- ok review !2: draft · 1 finding(s)
- ok review !2 on its own change: every finding on a file of its merge request
- ok nothing published: the reviews are drafts
- ok reviewed branches: as they were
- ok models: 3 model(s) answered: glm-4.5 22 ok, 1 failed · glm-4.5-air 3 ok, 5 failed · glm-5.3-flash 11 ok, 1 failed
- ok fault reached: glm-4.5-air failed 5 request(s) (error) – the works went on
- ok failover: the work went on with another model
