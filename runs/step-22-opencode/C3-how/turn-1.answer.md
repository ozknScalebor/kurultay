Metin çizimi tamamen NanoVG API'siyle, `TextBox::draw(NVGcontext* ctx)` içinde yapılır (src/textbox.cpp:84). Kullanılan fonksiyonlar:

**Kurulum (kaynağa göre değişir)**
- `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` — src/textbox.cpp:116-117; döndürme okları için `"icons"` fontuna geçilip geri dönülür (153-154, 178-179)
- `nvgTextAlign(...)` — hizalama Left/Right/Center'a göre (182-195)

**Metnin kendisi**
- `nvgFillColor(...)` — aktif/etkin durumuna göre tema rengi (198-200)
- `nvgText(ctx, x, y, metin, nullptr)` — asıl çizim:
  - `mCommitted` iken `mValue` (boşsa placeholder) tek çağrıyla çizilir (215-216)
  - Düzenleme modundayken `mValueTemp` çizilir (245)
- `nvgTextBounds(...)` — metin/genişlik ölçümü; `preferredSize` içinde de boyut hesabı için kullanılır (72, 79, 140, 221, 246)
- `nvgTextGlyphPositions(...)` — düzenleme modunda imleç/seçim için glyph konumları (227, 250)

**Yardımıcı çizimler**
- `nvgSave` / `nvgIntersectScissor` / `nvgRestore` — görünen alanı kırpmak için (208-209, 282)
- Seçim: `nvgRect` + `nvgFill` (yarı saydam beyaz, 264-268)
- İmleç: `nvgMoveTo` + `nvgLineTo` + `nvgStroke` (turuncu dikey çizgi, 274-279)
- Birim metni ve birim görseli: `nvgText`, `nvgImagePattern` + `nvgFillPaint` (124-146)

Glyph konumları üzerinde çalışan yardımcılar: `updateCursor` (566), `cursorIndex2Position` (596), `position2CursorIndex` (607).

Not: ext/nanovg alt modülü bu klasörde bulunmadığı için NanoVG fonksiyonlarının iç uygulamasını (ör. nvgText'in glyph oluşturma/konumlandırma davranışı) doğrulayamadım; yukarıdaki bilgi yalnızca bu depodaki çağrı koduna dayanıyor.