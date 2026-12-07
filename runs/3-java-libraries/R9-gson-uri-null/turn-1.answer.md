Fixed: Gson no longer maps the JSON string "null" to a Java null when deserializing java.net.URI / java.net.URL.

Root cause & change (gson/src/main/java/com/google/gson/internal/bind/TypeAdapters.java):
- Both the URL and URI adapters had a legacy special case `if (nextString.equals("null")) return null;` after reading a JSON string. I removed it in both. The real-JSON-null branch (`in.peek() == JsonToken.NULL` → `in.nextNull(); return null;`) is untouched, so JSON null still deserializes to Ja