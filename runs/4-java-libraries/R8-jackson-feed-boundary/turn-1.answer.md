# Rapor (T1 – Asenkron parser'da parçalı beslemede geçersiz `}` kabulü)

## Bulunan hata (dosya: `src/main/java/tools/jackson/core/json/async/NonBlockingUtf8JsonParserBase.java`)

Blocking parser `{"a":}` ve `{"a":1,}`'yi (ALLOW_TRAILING_COMMA kapalıyken) her durumda reddederken, asenkron parser iki **resume** yolunda `}`'yi koşulsuz kabul ediyordu:

1. **İki nokta sonrası** — `_startValue()` (satır ~643): besleme `:`'dan hemen sonra (veya aradaki boşlukta) bitince parser `MINOR_VALUE_LEADING_WS