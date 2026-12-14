Metin çizimi tamamen `TextBox::draw()` içinde, NanoVG (nanovg) fonksiyonlarıyla yapılıyor (src\textbox.cpp:84). Not: ext/nanovg alt modülü bu klasörde olmadığı için nanovg'nin kendi iç uygulamasını inceleyemedim; yalnızca buradaki çağrıları söyleyebilirim.

**Hazırlık:**
- `nvgFontSize`, `nvgFontFace(ctx, "sans")` – yazı tipi ayarı (src\textbox.cpp:116-117); spin okları için "icons" fontu da kullanılıyor (153-154, 178-179'da geri dönülüyor)
- `nvgTextAlign` – hizalama, `mAlignment`'a göre LEFT/RIGHT/CENTER + MIDDLE (182-195)
- `nvgFillColor` – metin rengi, `mTheme->mTextColor` / `mDisabledTextColor` (198-200)
- `nvgSave` + `nvgIntersectScissor` + `nvgRestore` – metin kutusunun görünür alanına kırpma (208-209, 282)

**Asıl çizim:**
- `nvgText(ctx, x, y, metin, nullptr)` – metni çizen temel fonksiyon:
  - `mCommitted` ise `mValue` (boşsa `mPlaceholder`) çizilir (215-216)
  - Düzenleme modundayken `mValueTemp` çizilir (245)
- Birim metni (`mUnits`) de `nvgText` ile sağa dayalı çizilir (143-144)

**Ölçüm ve imleç hesabı (düzenleme modunda):**
- `nvgTextBounds` – metin genişliği/yüksekliği ölçümü (221, 246; `preferredSize` içinde de 79)
- `nvgTextGlyphPositions` – her glifin x konumu, en fazla 1024 glif (227, 250)
- Sınıfın kendi yardımcıları: `updateCursor` (566), `cursorIndex2Position` (596), `position2CursorIndex` (607)

**Seçim ve imleç (caret) çizimi:**
- Seçim: `nvgBeginPath` + `nvgRect` + `nvgFill` (yarı saydam beyaz) (264-268)
- Caret: `nvgBeginPath` + `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (turuncu, `nvgStrokeColor`/`nvgStrokeWidth`) (274-279)

Özetle: ölçüm `nvgTextBounds`/`nvgTextGlyphPositions` ile, çizim `nvgText` ile yapılıyor; kaydırma `mTextOffset` ofsetiyle, kırpma da scissor ile sağlanıyor.