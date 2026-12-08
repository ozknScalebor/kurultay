Fixed LANG-1840: ReflectionToStringBuilder with MultilineRecursiveToStringStyle threw a NullPointerException for a Map field holding a null key or null value.

Root cause: ToStringStyle.appendDetail(Map, ...) renders each entry via appendInternal → appendDetail(Object). RecursiveToStringStyle.appendDetail(Object) guards with `value != null`, but MultilineRecursiveToStringStyle's override dropped that guard and called `value.getClass()` on null → NPE.

Change:
- src/main/java/org/apache/commons/l