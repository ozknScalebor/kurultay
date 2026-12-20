Metin çizimi tamamen NanoVG (nanovg) fonksiyonlarıyla `TextBox::draw()` içinde yapılıyor (src/textbox.cpp:84). Akış şöyle:

**Yazı tipi kurulumu** (src/textbox.cpp:116-118)
- `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` ile font ayarlanır; hizalama `mAlignment`'a göre `nvgTextAlign` ile belirlenir (src/textbox.cpp:182-195).

**Asıl metin çizimi**
- `mCommitted == true` ise tek çağrıyla `nvgText(ctx, ...)` çizilir; değer boşsa `mPlaceholder` kullanılır (src/textbox.cpp:214-216).
- Düzenleme modundaysa (`mCommitted == false`):
  - `nvgTextBounds` ile metnin sınırları/satır yüksekliği hesaplanır (src/textbox.cpp:221),
  - `nvgTextGlyphPositions` ile her harfin x konumu (`NVGglyphPosition`) alınır (src/textbox.cpp:227),
  - `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` yardımcılarıyla imleç/seçim konumları bulunur,
  - metin `mTextOffset` kaydırmasıyla tekrar `nvgText` ile çizilir (src/textbox.cpp:245),
  - seçim `nvgRect` + `nvgFill` ile yarı saydam beyaz, imleç `nvgMoveTo`/`nvgLineTo` + `nvgStroke` ile turuncu çizgi olarak çizilir (src/textbox.cpp:263-279).

**Destekleyici çizimler**
- Birim metni: `nvgTextBounds` + `nvgText` (sağ hizalı); birim görseli: `nvgImageSize` + `nvgImagePattern` + `nvgFill` (src/textbox.cpp:124-146).
- Spin okları (odakta değilken): `nvgFontFace(ctx, "icons")` fontuyla yine `nvgText` üzerinden ikon karakterleri çizilir (src/textbox.cpp:150-180).
- Taşan metni kırpmak için `nvgSave` + `nvgIntersectScissor` + `nvgRestore` kullanılır (src/textbox.cpp:208-209, 282).

Ayrıca `preferredSize()` içinde ideal genişlik hesabı için `nvgTextBounds` çağrılır (src/textbox.cpp:72, 79).

Not: ext/nanovg altmodülü burada olmadığından bu NanoVG fonksiyonlarının iç uygulamalarını (kaynak kodunu) inceleyemedim; yalnızca TextBox'ın onları nasıl kullandığını doğrulayabildim.