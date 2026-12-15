Metin çizimi `TextBox::draw()` içinde yapılır (src\textbox.cpp:84-283) ve tamamı NanoVG fonksiyonlarıyla çizilir:

**Kurulum**
- `nvgFontSize` / `nvgFontFace(ctx, "sans")` – yazı tipi ayarı (116-117)

**Metnin kendisi**
- `nvgTextAlign` – hizalama sola/sağa/ortaya göre (182-195)
- `nvgSave` + `nvgIntersectScissor` – görünür metin alanı kırpılır (208-209)
- Kaydedilmiş (mCommitted) durumda: `nvgText` ile `mValue` veya boşsa `mPlaceholder` çizilir (215-216)
- Düzenleme modunda:
  - `nvgTextBounds` – metin sınırı/satır yüksekliği hesabı (221)
  - `nvgTextGlyphPositions` – imleç konumu için glyph dizileri (227, 250)
  - `nvgText` – kaydırma ofsetiyle (`mTextOffset`) `mValueTemp` çizilir (245)

**İmleç ve seçim (düzenleme modunda)**
- Yardımcılar: `updateCursor` (566), `cursorIndex2Position` (596), `position2CursorIndex` (607)
- Seçim: `nvgRect` + `nvgFill` yarı saydam beyaz (264-268)
- İmleç: `nvgMoveTo` + `nvgLineTo` + `nvgStroke` turuncu dikey çizgi (274-279)

**Yan öğeler**
- Birim metni (`mUnits`): `nvgTextBounds` ile genişlik ölçüp `nvgText` ile sağa hizalı çizilir; `mUnitsImage` varsa `nvgImagePattern` + `nvgFill` ile resim çizilir (124-146)
- Spin okları: "icons" font yüzüyle `nvgText` (153-175)

Not: `ext/nanovg` submodule'ü olmadığından NanoVG fonksiyonlarının iç uygulamasını inceleyemedim; yalnızca çağıran tarafı doğrulayabildim.