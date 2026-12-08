Fixed Gson silently turning the JSON string "null" into a Java null when deserializing java.net.URI and java.net.URL.

Change (gson/src/main/java/com/google/gson/internal/bind/TypeAdapters.java):
- Removed the legacy `if (nextString.equals("null")) return null;` special-case from both the URL and URI adapters. The existing `in.peek() == JsonToken.NULL` branch still handles a real JSON null, so null handling is unchanged for actual nulls; any other string (including "null") is now passed to `new