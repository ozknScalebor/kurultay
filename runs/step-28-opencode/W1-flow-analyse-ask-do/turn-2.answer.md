**`naturaldelta`** (src/humanize/time.py:94) — *yaklaşık/tahmini* tek birim verir; en anlamlı birime yuvarlar: `timedelta(seconds=3633) → "an hour"`, `timedelta(seconds=1001) → "17 minutes"`. `naturaltime` ("3 minutes ago") bu fonksiyonu kullanır.

**`precisedelta`** (src/humanize/time.py:476) — *kesin* ve çoklu birimli çıktı verir; hiçbir süreyi kaybetmez: aynı değer → `"2 days, 1 hour and 33.12 seconds"`. Ek olarak `minimum_unit` (milisaniye/mikrosaniye çözünürlüğü), `suppress` (örn. `suppress=["days"]` → `"49 hours and 33.12 seconds"` — kalan birimler süreyi koruyacak şekilde ayarlanır) ve `format` (ondalık biçimi, `"%0.4f"`) alır.

**Hangisi ne zaman:**
- Kullanıcıya "x önce" tarzı kaba süre göstermek → `naturaldelta` (veya `naturaltime`); "17 minutes" gibi tek birim yeterliyse.
- Süre ölçümü, süreç/log süresi, raporlama gibi hassasiyetin önemli olduğu durumlar → `precisedelta`; tam döküm, birim bastırma veya ondalık kontrol istiyorsan.

Not: `naturaldelta` yuvarlar (90 sn → "a minute"), `precisedelta` yuvarlamaz (90 sn → "1 minute and 30 seconds").