Metin çizimi `TextBox::draw(NVGcontext* ctx)` içinde yapılıyor (src/textbox.cpp:84). Tüm çizim NanoVG API'si ile:

**Temel metin:**
- `nvgFontSize`, `nvgFontFace(ctx, "sans")` – yazı tipi ayarı (textbox.cpp:116-117)
- `nvgTextAlign` – hizalama (`NVG_ALIGN_LEFT/RIGHT/CENTER | NVG_ALIGN_MIDDLE`, textbox.cpp:182-195)
- `nvgText` – değer ya da placeholder'ı çizer (textbox.cpp:215, 245)

**Edit modunda (commit edilmemişse, textbox.cpp:218-281):**
- `nvgTextBounds` – metnin sınır kutusu ve satır yüksekliği (`lineh`) için (textbox.cpp:221, 246)
- `nvgTextGlyphPositions` – her karakterin (glyph) X konumu, en fazla 1024 glyph (textbox.cpp:227, 250)
- `updateCursor(...)` ve `cursorIndex2Position(...)` (textbox.cpp:566, 596) – glyph konumlarından imleç X koordinatını ve `mTextOffset` kaydırmasını hesaplar
- Seçim: `nvgRect` + `nvgFill` (textbox.cpp:264-268); imleç: `nvgMoveTo`/`nvgLineTo` + `nvgStroke` (textbox.cpp:274-279)

**Diğer ilgili parçalar:**
- `nvgSave` + `nvgIntersectScissor` + `nvgRestore` – metin kutusunun görünür alanına kırpma (textbox.cpp:208-209, 282)
- Birim etiketi: metin ise `nvgTextBounds` + `nvgText`, resim ise `nvgImageSize` + `nvgImagePattern` + `nvgFill` (textbox.cpp:124-146)
- Spinnable okları: `nvgFontFace(ctx, "icons")` ile temadaki ikonlar `nvgText` ile çizilir (textbox.cpp:150-180)
- Kutu arka planı/kenarlığı da `nvgBoxGradient`, `nvgRoundedRect`, `nvgFillPaint`, `nvgFill`, `nvgStroke` ile aynı fonksiyonda çizilir (textbox.cpp:87-114)

Not: ext/nanovg alt modülü bu klasörde olmadığı için NanoVG fonksiyonlarının iç uygulamalarını inceleyemedim; yukarıdaki bilgi yalnızca textbox.cpp içinden yapılan çağrılara dayanıyor.