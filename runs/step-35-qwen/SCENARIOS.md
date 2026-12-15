# Scenario step (qwen)

3 scenarios: 3 pass, 0 warn, 0 fail

| Scenario | Agent | Verdict | Time | Turns |
|---|---|---|---|---|
| JM1-git-auto-note – Run's window, Git and Auto, with a first note: the note is in the task and the agent follows it | qwen | ✅ pass | 3 min | 1: done (2 files) |
| JM2-local-auto-live-note – Run's window, Local and Auto: the work in the person's folder; a note while the agent works is done too | qwen | ✅ pass | 2 min | 1: done (3 files) |
| JM3-git-manual – Run's window, Git and Manual: a conversation – the person answers, writes more, then Create merge request | qwen | ✅ pass | 6 min | 1: done (2 files) |

## JM1-git-auto-note (qwen) – pass

- ok changed where expected: Kalem\.java changed
- ok changed where expected: SatirIndirimiTest\.java changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-1 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok commit: fix: apply line discount to order total
- ok work log: Note added by the user in Kurultay
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JM2-local-auto-live-note (qwen) – pass

- ok changed where expected: Kalem\.java changed
- ok changed where expected: README\.md changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-2 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok work log: new note while working
- ok your own changes: the file of the person that was not committed is still there, and not in the commit
- ok hidden check: tests the agent did not see pass with its change (2 s)

## JM3-git-manual (qwen) – pass

- ok changed where expected: Kalem\.java changed
- ok jira result: merge-request
- ok merge request: 1 opened: kurultay/KUR-3 → main: feat: Sipariş toplamında satır indirimi uygulanmıyor
- ok Jira comment: Kurultay opened a merge request: [http://gitlab.local/team/app/-/merge_requests/1|http://gitlab.local/team/app/-/merge_requests/1]
- ok conversation: 2 turn(s) (at least 2)
- ok hidden check: tests the agent did not see pass with its change (2 s)
