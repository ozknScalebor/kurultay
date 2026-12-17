`TextBox::draw` (src/textbox.cpp:84) metni NanoVG fonksiyonlarıyla çizer:

**Temel yazı ayarları**
- `nvgFontSize` (textbox.cpp:116, 197) – punto ayarı
- `nvgFontFace` (textbox.cpp:117) – "sans" yazı tipi (spin okları için geçici olarak "icons", 153–179)
- `nvgTextAlign` (textbox.cpp:142, 184–192) – `mAlignment`'a göre LEFT/RIGHT/CENTER + MIDDLE
- `nvgFillColor` (textbox.cpp:141, 198) – metin rengi (`mTheme->mTextColor` / disabled)

**Asıl metin çizimi**
- `nvgText` (textbox.cpp:215) – commit'liyken `mValue` (boşsa `mPlaceholder`); düzenleme modundayken 245. satırda `mValueTemp`, `mTextOffset` kaydırmasıyla
- Metin, `nvgIntersectScissor` (textbox.cpp:209) ile kırpılan alan içinde çizilir (öncesinde `nvgSave`, sonunda textbox.cpp:282'de `nvgRestore`)

**Ölçüm / imleç hesabı**
- `nvgTextBounds` (textbox.cpp:79, 140, 221, 246) – metin genişliği ve yüksekliği (`preferredSize` ve birim etiketi için de)
- `nvgTextGlyphPositions` (textbox.cpp:227, 250) – her glifin x konumu (en fazla 1024 glif, `NVGglyphPosition glyphs[maxGlyphs]`)
- `TextBox::updateCursor` (textbox.cpp:566) ve `TextBox::cursorIndex2Position` – glif konumlarından imleç/seçim x koordinatını bulur; `mTextOffset` metnin kaydırılan alan içinde kalması için güncellenir (237–240)

**İmleç ve seçim çizimi**
- Seçim: `nvgRect` + `nvgFill` (textbox.cpp:264–268)
- İmleç: `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (textbox.cpp:274–279)

**Diğer**
- Birim etiketi: `nvgText` ile sağa hizalı (textbox.cpp:143) veya `nvgImagePattern` + `nvgFill` ile resim (textbox.cpp:129–137)
- Spin okları: "icons" fontuyla iki `nvgText` çağrısı (textbox.cpp:165, 175)

Not: `preferredSize` içindeki genişlik ölçümleri de aynı NanoVG metin fonksiyonlarına dayanır.