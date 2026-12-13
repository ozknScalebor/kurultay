TextBox'ta metin çizimi tamamen `TextBox::draw()` içinde yapılır (src/textbox.cpp:84) ve NanoVG çağrıları kullanılır:

**Temel akış:**
1. `nvgFontSize` + `nvgFontFace(ctx, "sans")` – yazı tipi ayarlanır (src/textbox.cpp:116-117)
2. `nvgTextAlign` – `mAlignment`'a göre LEFT/RIGHT/CENTER | MIDDLE (src/textbox.cpp:182-195)
3. `nvgSave` + `nvgIntersectScissor` – görünür metin alanı kırpılır (src/textbox.cpp:208-209)
4. `nvgText` – asıl metin çizimi iki durumda:
   - `mCommitted` ise: `mValue` (boşsa `mPlaceholder`) çizilir (src/textbox.cpp:215-216)
   - Düzenleme modundaysa: `mValueTemp` çizilir (src/textbox.cpp:245)

**Düzenleme modunda ek olarak:**
- `nvgTextBounds` – metin genişliği/satır yüksekliği hesaplanır (src/textbox.cpp:221)
- `nvgTextGlyphPositions` – her glifin x konumu `NVGglyphPosition glyphs[]` dizisine alınır (en fazla 1024 glif, src/textbox.cpp:227)
- `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` (textbox.h:102-107'de tanımlı) – fare/klavye konumu ile imleç indeksi dönüşümü yapılır
- Seçim: `nvgRect` + `nvgFill` ile yarı saydam beyaz kutu (src/textbox.cpp:264-268)
- İmleç: `nvgMoveTo`/`nvgLineTo` + `nvgStroke` ile turuncu dikey çizgi (src/textbox.cpp:274-279)

**İlgili çizimler:** birim metni (`nvgText`, src/textbox.cpp:143) ve spin okları "icons" fontuyla `nvgText` ile çizilir (src/textbox.cpp:153-179); `preferredSize` içinde metin genişliği için de `nvgTextBounds` kullanılır (src/textbox.cpp:72, 79).

Not: `ext/nanovg` submodule'ü bu klasörde olmadığı için `nvgText`, `nvgTextGlyphPositions` vb. fonksiyonların iç uygulamasını inceleyemedim; yalnızca TextBox tarafındaki kullanımları doğrulayabildim.