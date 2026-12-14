Metin çizimi `TextBox::draw(NVGcontext*)` içinde yapılıyor (src/textbox.cpp:84). Kullanılan NanoVG fonksiyonları:

- **Font ayarı:** `nvgFontSize` (textbox.cpp:116, 197), `nvgFontFace` (textbox.cpp:117, "sans"; spin okları için textbox.cpp:153'te "icons")
- **Hizalama ve renk:** `nvgTextAlign` (textbox.cpp:184-192, sola/sağa/ortaya göre), `nvgFillColor` (textbox.cpp:141, 198)
- **Ölçüm:** `nvgTextBounds` (textbox.cpp:221, 246) — metin genişliği/satır yüksekliği ve `preferredSize` içinde de (textbox.cpp:72, 79)
- **Glyph konumları:** `nvgTextGlyphPositions` (textbox.cpp:227, 250) — imleç/seçim hesabı için
- **Asıl çizim:** `nvgText` (textbox.cpp:215 committed modda `mValue`/`mPlaceholder`, textbox.cpp:245 düzenleme modunda `mValueTemp`; birimler textbox.cpp:143, spin okları textbox.cpp:165 ve 175)
- **Kırpma:** `nvgSave` + `nvgIntersectScissor` + `nvgRestore` (textbox.cpp:208-282) — görünür alan dışı metin kırpılır

Bunlara yardımcı sınıf içi fonksiyonlar: `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` (textbox.cpp:566-621). Not: NanoVG'nin kendisi `ext/nanovg` alt modülünde olduğu için bu fonksiyonların iç uygulamasını inceleyemedim.