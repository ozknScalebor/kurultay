Fixed Gson silently turning the JSON string "null" into a Java null when deserializing java.net.URI and java.net.URL.

Change:
- gson/src/main/java/com/google/gson/internal/bind/TypeAdapters.java: removed the `nextString.equals("null") → return null` special case from both the URL and URI adapter `read` methods. A real JSON null (token NULL) still returns Java null; any string, including "null", is now handed to the constructor: `new URI("null")` yields the valid relative URI reference "null" (s