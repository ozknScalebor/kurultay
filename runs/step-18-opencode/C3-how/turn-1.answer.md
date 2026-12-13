Metin çizimi `TextBox::draw()` içinde yapılır (src\textbox.cpp:84), hepsi NanoVG (`NVGcontext`) API'siyle:

**Temel metin çizimi**
- `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` – yazı tipi ayarı (textbox.cpp:116-117)
- `nvgTextAlign` – hizalamaya göre `NVG_ALIGN_LEFT/RIGHT/CENTER | NVG_ALIGN_MIDDLE` (textbox.cpp:182-195)
- `nvgFillColor` – aktif/pasif renk seçimi (`mTheme->mTextColor` / `mDisabledTextColor`) (textbox.cpp:198)
- `nvgText(...)` – asıl çizim:
  - `mCommitted` ise `mValue` (boşsa `mPlaceholder`) çizilir (textbox.cpp:215-216)
  - Düzenleme modundaysa `mValueTemp` çizilir (textbox.cpp:245)

**Ölçüm ve imleç hesabı**
- `nvgTextBounds` – metnin piksel genişliği/çerçevesi (`preferredSize`, birimler, satır yüksekliği) (textbox.cpp:79, 221, 246)
- `nvgTextGlyphPositions` – her glifin x konumu; imleç/seçim için (textbox.cpp:227, 250)
- Bunlar `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` yardımcılarıyla kullanılır (textbox.cpp:229, 596, 607)

**Diğer**
- `nvgSave` / `nvgIntersectScissor` / `nvgRestore` – metin, kutu içine kırpılarak çizilir; `mTextOffset` yatay kaydırma yapar (textbox.cpp:208-212, 282)
- Seçim: `nvgRect` + `nvgFill`; imleç: `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (textbox.cpp:264-279)
- Birim metni ve spin okları da `nvgText` ile, "icons" font yüzüyle çizilir (textbox.cpp:143, 165, 175)

Not: ext/nanovg alt modülü bu klasörde bulunamadığı için NanoVG fonksiyonlarının iç uygulamasını inceleyemedim; yalnızca buradaki çağrıları doğrulayabildim.