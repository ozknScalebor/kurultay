`TextBox::draw(NVGcontext*)` fonksiyonunda (src/textbox.cpp:84) metin çizimi NanoVG API'si ile yapılıyor. Kullanılan fonksiyonlar:

**Metnin kendisi için:**
- `nvgFontSize` (satır 116, 197) – yazı boyutunu ayarlar
- `nvgFontFace(ctx, "sans")` (satır 117) – fontu seçer
- `nvgTextAlign` (satır 142, 162, 184–192) – `mAlignment`'a göre LEFT/RIGHT/CENTER + MIDDLE hizalama
- `nvgFillColor` (satır 141, 198) – metin rengi (`mTheme->mTextColor` / `mDisabledTextColor`)
- `nvgText` (satır 143, 165, 175, 215, 245) – asıl çizimi yapan fonksiyon:
  - `mCommitted == true` iken `mValue` (boşsa `mPlaceholder`) çizilir (satır 215)
  - Düzenleme modundayken `mValueTemp` çizilir (satır 245)

**Ölçüm ve imleç hesabı için:**
- `nvgTextBounds` (satır 72, 79, 140, 221, 246) – metin genişliği/sınır kutusu (ayrıca `preferredSize` içinde de)
- `nvgTextGlyphPositions` (satır 227, 250) – her glifin x konumu; `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` yardımcı fonksiyonlarıyla imleç/seçim konumu bulunur

**Kırpma ve kaydırma için:**
- `nvgSave` / `nvgIntersectScissor` / `nvgRestore` (satır 208–209, 282) – görünür metin alanı dışını kırpar
- `mTextOffset` kaydırması (satır 212, 237–242) – imleç görünür alanda kalması için metni yatay kaydırır

**Seçim ve imleç çizimi (düzenleme modunda):**
- Seçim: `nvgBeginPath` + `nvgRect` + `nvgFill` (satır 264–268, yarı saydam beyaz)
- İmleç: `nvgMoveTo` + `nvgLineTo` + `nvgStroke` (satır 274–279, turuncu dikey çizgi)

Ayrıca birim görseli `nvgImagePattern`/`nvgFillPaint` ile, spinnable okları ise "icons" fontuyla `nvgText` üzerinden çiziliyor (satır 150–180).

Not: `ext/nanovg` alt modülü bu klasörde bulunamadığı için `nvgText`, `nvgTextGlyphPositions` vb. fonksiyonların iç implementasyonunu inceleyemedim; sadece bu depodaki kullanımları doğrulayabildim.