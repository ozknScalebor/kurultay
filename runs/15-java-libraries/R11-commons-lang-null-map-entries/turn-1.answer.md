Fixed LANG-1840: `ReflectionToStringBuilder` with `MultilineRecursiveToStringStyle` threw a NullPointerException when a Map field held a null key or null value.

Root cause: the base `ToStringStyle.appendDetail(Map)` dispatches each entry key/value through `appendInternal`, which lands in `MultilineRecursiveToStringStyle.appendDetail(Object)`; that override called `value.getClass()` without a null check (its parent `RecursiveToStringStyle` guards null first, which is why it worked).

Change (one