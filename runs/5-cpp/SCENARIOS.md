# Scenarios

1 scenarios: 0 pass, 1 warn, 0 fail

| Scenario | Verdict | Time | Turns |
|---|---|---|---|
| C1-change-broken-build – A change where the build cannot run (submodules missing) | ⚠️ warn | 22 min | task: dry-run (2 files) |

## C1-change-broken-build – warn

- **warn** turn 1 · repeated calls: edit_file {"new_text":"Button::Button(Widget *parent, const std::string &caption, int icon)\n    : W ×2
- ok broken build told: the agent heard the build cannot run here
- ok mode: task – expected task
- ok changed where expected: button changed
- ok broken build told: the agent was told early
- ok no repair of the environment: the agent did not try to fetch or link dependencies
