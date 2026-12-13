TextBox sınıfının metin çizimini inceleyeceğim. Önce ilgili dosyaları bulayım.

`src/textbox.cpp` içindeki `draw()` metodunu inceledim; satır referansları için ana çağrıların yerlerini hızlıca doğrulayayım.

Metin çizimi tamamen NanoVG üzerinden yapılıyor; çekirdek yer `src/textbox.cpp` içindeki `TextBox::draw(NVGcontext* ctx)` (satır 85). NanoVG, GL tabanlı vektörel 2D çizim kütüphanesi; kutu GPU'da değil, her karede CPU tarafından yeniden çizilir.

## Çizim akışı (`draw()`, src/textbox.cpp:85)

**1. Yazı tipi kurulumu** (textbox.cpp:116-117)
- `nvgFontSize(ctx, fontSize())` — punto, temadan (`mTheme->mTextBoxFontSize`)
- `nvgFontFace(ctx, "sans")` — ana metin için "sans" yüzü; spin okları için geçici olarak `"icons"` yüzü kullanılır (153), sonra geri dönülür (178-179)

**2. Hizalama** (textbox.cpp:182-194)
- `nvgTextAlign()` — `mAlignment`'a göre `NVG_ALIGN_LEFT/RIGHT/CENTER` ile `NVG_ALIGN_MIDDLE` birleştirilir; `drawPos` buna göre kaydırılır.

**3. Renk** (textbox.cpp:197-199)
- `nvgFillColor()` — aktifse `mTheme->mTextColor`, değilse `mTheme->mDisabledTextColor`

**4. Kırpma** (textbox.cpp:206-209)
- `nvgSave()` + `nvgIntersectScissor()` + sonunda `nvgRestore()` — metnin kutu dışına taşmaması için görünür alan kırpılır (birim etiketi ve spin okları alanı hariç tutulur).

**5. Asıl metin çizimi — `nvgText()`**, üç yerde:
- **Birim etiketi** (`mUnits`, sağda): textbox.cpp:143
- **Kaydedilmiş değer** (`mCommitted` true): `mValue` ya da boşsa `mPlaceholder` çizilir (textbox.cpp:215)
- **Düzenleme modundaki geçici değer** (`mValueTemp`): textbox.cpp:245, üzerine `mTextOffset` ofseti eklenerek (yatay kaydırma)

**6. Düzenleme modundaki ek çizimler** (textbox.cpp:218-276)
- `nvgTextBounds()` — metin genişliği/satır yüksekliği ölçümü
- `nvgTextGlyphPositions()` — her glifin x konumu; imleç/seçim hesapları bunun üzerinden yapılır
- Seçim vurgusu: `nvgRect` + `nvgFill` (yarı saydam beyaz, textbox.cpp:264-268)
- İmleç (caret): `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (turuncu çizgi, textbox.cpp:270-275)

## İmleç-konum yardımcıları

Glif konumları ile karakter indeksi arasında dönüşüm yapan üç yardımcı metot `draw()` içinde kullanılır:
- `updateCursor()` (textbox.cpp:384) — fare tıklama/sürüklemeyi imleç konumuna çevirir
- `cursorIndex2Position()` (textbox.cpp:410) — karakter indeksi → x pikseli
- `position2CursorIndex()` (textbox.cpp:420) — x pikseli → en yakın karakter indeksi

Ayrıca `preferredSize()` (textbox.cpp:66) widget'ın tercih edilen boyutunu hesaplarken metin genişliğini `nvgTextBounds()` ile ölçer (textbox.cpp:79).

Özetle: `nvgFontSize` → `nvgFontFace` → `nvgTextAlign` → `nvgFillColor` → `nvgIntersectScissor` (kırpma) → `nvgText` zinciri metni çizer; düzenleme modunda ek olarak `nvgTextGlyphPositions`/`nvgTextBounds` ile imleç ve seçim geometrisi hesaplanıp path çizimiyle (`nvgRect`/`nvgFill`/`nvgStroke`) görselleştirilir. Not: `ext/nanovg` alt modülü bu depoda bulunmadığı için `nvg*` fonksiyonlarının iç uygulamasını inceleyemedim; yalnızca NanoGUI tarafındaki kullanımını doğrulayabildim.