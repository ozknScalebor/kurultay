Metin çizimi tamamen `TextBox::draw(NVGcontext* ctx)` içinde, NanoVG (nanovg) API'siyle yapılır — src/textbox.cpp:84. Akış şöyle:

**Temel metin:**
- `nvgFontSize` / `nvgFontFace(ctx, "sans")` – yazı tipi ayarı (textbox.cpp:116-117)
- `nvgTextAlign` – `mAlignment`'a göre LEFT/RIGHT/CENTER | MIDDLE hizalaması (textbox.cpp:182-195)
- `nvgFillColor` – aktif/pasif metin rengi (`mTheme->mTextColor` / `mDisabledTextColor`) (textbox.cpp:198)
- `nvgSave` + `nvgIntersectScissor` – görünür alan kırpma (textbox.cpp:208-209), çizim sonrası `nvgRestore`
- `nvgText(...)` – asıl çizim: `mCommitted` ise `mValue` (boşsa `mPlaceholder`), düzenleme modundaysa `mValueTemp` (textbox.cpp:215, 245)

**Düzenleme modu ekstraları:**
- `nvgTextBounds` – metin genişliği/yüksekliği ve satır yüksekliği (textbox.cpp:221, 246)
- `nvgTextGlyphPositions` – glif başına x konumları (en fazla 1024), imleç konumu hesabı için (textbox.cpp:227, 250)
- `updateCursor` / `cursorIndex2Position` / `position2CursorIndex` – fare konumu ↔ imleç indeksi dönüşümü (textbox.cpp:566, 596, 607)
- Seçim: `nvgRect` + `nvgFill` (textbox.cpp:264-268); imleç: `nvgBeginPath` + `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (textbox.cpp:274-279). Kaydırma için `mTextOffset` kullanılır.

**Yan öğeler de aynı yolla çizilir:** birim metni `nvgText` ile, spinnable okları `"icons"` fontuyla `nvgText` ile (textbox.cpp:139-146, 150-180). Ayrıca `preferredSize` metin genişliğini `nvgTextBounds` ile ölçer (textbox.cpp:62-82).

Not: Bu hesaplamaların altında yatan nanovg implementasyonu (ext/nanovg alt modülü) bu klasörde bulunmadığı için `nvgText` vb. fonksiyonların iç çalışmasını koddan doğrulayamadım.