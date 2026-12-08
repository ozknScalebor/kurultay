Asenkron (non-blocking) JSON parser'da, girdi parça sınırlarına bağlı olarak geçersiz JSON'un kabul edilmesi düzeltildi.

Kök neden (src/main/java/tools/jackson/core/json/async/NonBlockingUtf8JsonParserBase.java – hem byte-array hem byte-buffer asenkron parser'lar bu sınıftan türer):
1. `{"a":}` – `_startValueExpectColon` iki nokta üst üste (`:`) sonra girdi bitince `MINOR_VALUE_LEADING_WS`'e asılıyor; devam eden `_startValue('}')` `}`'i koşulsuz `_closeObjectScope()`'a yönlendirip nesneyi hatas