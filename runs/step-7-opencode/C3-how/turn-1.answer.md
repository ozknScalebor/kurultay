Metin çizimi `TextBox::draw()` içinde yapılır (src/textbox.cpp:84) ve tamamı NanoVG (nanovg) fonksiyonlarıyla olur:

**Ana çizim akışı (src/textbox.cpp:84-283):**
- `nvgBeginPath` / `nvgRoundedRect` / `nvgFillPaint` / `nvgFill` / `nvgStrokeColor` / `nvgStroke` — önce kutunun arka planı ve kenarlığı (`nvgBoxGradient` ile) çizilir
- `nvgFontSize(ctx, fontSize())` + `nvgFontFace(ctx, "sans")` — font ayarlanır (satır 116-117)
- `nvgTextAlign` — `mAlignment`'a göre `NVG_ALIGN_LEFT/RIGHT/CENTER | NVG_ALIGN_MIDDLE` (satır 182-195)
- `nvgSave` / `nvgIntersectScissor` / `nvgRestore` — görünen alan kırpılır (satır 208-209, 282)
- `nvgText(ctx, drawPos.x(), drawPos.y(), ...)` — asıl metin çizimi iki durumda:
  - **Committed** (satır 214-216): boşsa `mPlaceholder`, değilse `mValue` çizilir
  - **Editing** (satır 217-281): `mValueTemp` çizilir; ayrıca seçim dikdörtgeni (`nvgRect` + `nvgFillColor` + `nvgFill`, satır 263-268) ve imleç çizgisi (`nvgMoveTo`/`nvgLineTo` + `nvgStroke`, sarı `nvgRGBA(255,192,0,255)`, satır 273-279)

**Yardımcı NanoVG fonksiyonları:**
- `nvgTextBounds` — metin genişliği/yüksekliği ölçümü (`preferredSize`, units, satır 221)
- `nvgTextGlyphPositions` — glif pozisyonları; `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` (TextBox'ın kendi metodları, satır 566-621) ile imleç/seçim hesabı için kullanılır
- `nvgFillColor` — metin rengi (tema: `mTextColor` / `mDisabledTextColor`, satır 198)

Ek olarak spinnable durumunda oklar "icons" fontuyla `nvgText` ile çizilir (satır 150-180); units metni de `nvgTextAlign(RIGHT)` ile çizilir (satır 139-146).

Not: `ext/nanovg` submodule'ü bu klasörde bulunamadığı için NanoVG fonksiyonlarının gerçek implementasyonlarını (`nvgText`, `nvgTextGlyphPositions` vb.) inceleyemedim — yalnızca nanogui tarafındaki kullanımları doğrulayabildim.