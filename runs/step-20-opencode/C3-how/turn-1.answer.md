`TextBox`'ın metin çizimi tamamen `TextBox::draw(NVGcontext*)` içinde yapılır (src\textbox.cpp:84) ve NanoVG fonksiyonlarını kullanır:

**Temel metin kurulumu**
- `nvgFontSize` / `nvgFontFace` (src\textbox.cpp:116-117) — yazı tipi ve boyutu ("sans" fontu; spinnable iken oklar için "icons" fontu, 153-154).
- `nvgTextAlign` (src\textbox.cpp:182-195) — `mAlignment`'a göre `NVG_ALIGN_LEFT/RIGHT/CENTER | NVG_ALIGN_MIDDLE`.
- `nvgFillColor` (src\textbox.cpp:198) — aktif/pasif metin rengi (`mTheme->mTextColor` / `mDisabledTextColor`).

**Ölçüm ve imleç hesabı**
- `nvgTextBounds` (src\textbox.cpp:79, 140, 221, 246) — metin ve birimlerin genişliği, satır yüksekliği.
- `nvgTextGlyphPositions` (src\textbox.cpp:227, 250) — her glifin x konumu; imleç/seçim hesabında kullanılır.
- Yardımcılar: `updateCursor` (src\textbox.cpp:566), `cursorIndex2Position` (src\textbox.cpp:596), `position2CursorIndex` (src\textbox.cpp:607).

**Kırpma ve çizim**
- `nvgSave` + `nvgIntersectScissor` + `nvgRestore` (src\textbox.cpp:208-209, 282) — görünen metin alanı kırpılır; kaydırma `mTextOffset` ile yapılır.
- `nvgText` (src\textbox.cpp:215, 245) — asıl metin çizimi:
  - `mCommitted == true` ise `mValue` (boşsa `mPlaceholder`) tek çağrıyla çizilir.
  - Düzenleme modundayken (`mValueTemp`) metin glif pozisyonlarıyla çizilir; ayrıca seçim `nvgRect`+`nvgFill` (src\textbox.cpp:264-268) ve imleç `nvgMoveTo`/`nvgLineTo`+`nvgStroke` (src\textbox.cpp:274-279) ile çizilir.
- Birim metni için de `nvgText` (src\textbox.cpp:143), birim resmi için `nvgImagePattern`+`nvgFill` (src\textbox.cpp:129-137) kullanılır; spin okları yine `nvgText` ile ikon olarak çizilir (src\textbox.cpp:165, 175).

Not: ext/nanovg alt modülü bu klasörde olmadığı için bu nvg fonksiyonlarının iç uygulamasını (gerçek glif rasterleştirme vb.) inceleyemedim; yalnızca TextBox'ın API kullanımını doğrulayabildim.