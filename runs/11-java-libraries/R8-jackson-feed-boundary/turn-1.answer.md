Asenkron (non-blocking) JSON parser'ının, nesne içinde ':' veya ',' karakterinden hemen sonra gelen '}' karakterini, girdi o karakterden önce bölünmüşse sorunsuz kabul etmesi düzeltildi.

**Hata kökleri (async parser durumu makinesi, `NonBlockingUtf8JsonParserBase`):**
1. `':'` sonrasında parser `MINOR_VALUE_LEADING_WS` durumuna askıda kalıyor; `'}'` parça sınırından sonra geldiğinde `_startValue('}')` koşulsuz `_closeObjectScope()` yapıyordu → `{"a":}`, `{"a": }` kabul ediliyordu (ALLOW_TRAILIN