TextBox sınıfının metin çizimini incelemek için ilgili kaynak dosyaları okuyacağım.

`draw` fonksiyonunun tamamını okuyayım:

İmleç yardımcı fonksiyonlarına da bakayım:

Metin çizimi tamamen **NanoVG** aracılığıyla, `TextBox::draw(NVGcontext* ctx)` içinde yapılır (`src\textbox.cpp:84`). Akış şu şekilde:

## 1. Arka plan ve çerçeve
- `nvgBoxGradient` ile üç boya hazırlanır: `bg` (normal), `fg1` (odaklı/spin basılı) ve `fg2` (geçersiz format için kırmızı, satır 95).
- `nvgBeginPath` → `nvgRoundedRect` → `nvgFillPaint` → `nvgFill` ile gövde çizilir; ardından ikinci bir `nvgRoundedRect` + `nvgStrokeColor` + `nvgStroke` ile kenarlık (satır 110–114).

## 2. Yazı tipi kurulumu
- `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` (satır 116–117).
- Metin dikeyde ortalanır: `drawPos = (mPos.x, mPos.y + mSize.y*0.5 + 1)`.

## 3. Yan öğeler (units ve spin okları)
- **Birim görseli** (`mUnitsImage > 0`): `nvgImageSize` + `nvgImagePattern` + `nvgRect` + `nvgFill` (satır 125–137).
- **Birim metni** (`mUnits`): `nvgTextBounds` ile genişlik ölçülür, `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` + `nvgText` ile sağa çizilir (satır 140–143).
- **Spin okları** (`mSpinnable && !focused()`): `nvgFontFace(ctx, "icons")` fontuna geçilir, temadaki `mTextBoxUpIcon` / `mTextBoxDownIcon` Entypo karakterleri `nvgText` ile çizilir; sonra tekrar `"sans"` fontuna dönülür (satır 149–180).

## 4. Hizalama ve renk
- `mAlignment`'a göre `nvgTextAlign` `LEFT`/`RIGHT`/`CENTER` (hepsi `NVG_ALIGN_MIDDLE`) seçilir, `drawPos.x()` buna göre kaydırılır (satır 182–194).
- `nvgFillColor`: etkinse `mTheme->mTextColor`, değilse `mTheme->mDisabledTextColor` (satır 198).

## 5. Asıl metin — kırpma alanı içinde
- `nvgSave` + `nvgIntersectScissor` ile görünen alan kırpılır, sonda `nvgRestore` (satır 208–209, 282).

**Kaydedilmiş durumda (`mCommitted`)** — tek çağrı:
- `nvgText(ctx, drawPos, mValue.empty() ? mPlaceholder : mValue)` (satır 215): value boşsa placeholder çizilir.

**Düzenleme modunda (`!mCommitted`)** — imleç/seçim desteğiyle:
- `nvgTextBounds` ile satır yüksekliği (`textBound[3] - textBound[1]`) bulunur (satır 221).
- `nvgTextGlyphPositions` her karakterin x konumunu `NVGglyphPosition glyphs[1024]` dizisine doldurur (satır 227) — bunlar imleç hesabının temelidir.
- `updateCursor(...)` (satır 566): fare tıklama/sürükleme konumunu karakter indeksine çevirir; içeride `position2CursorIndex` kullanılır.
- Yatay kaydırma (`mTextOffset`): `cursorIndex2Position` ile imlecin ekran x'i hesaplanır; imleç kırpma alanının dışına taşarsa metin kaydırılır (satır 233–239).
- `nvgText` ile `mValueTemp` çizilir (satır 245).
- **Seçim**: `nvgRect` + `nvgFillColor(nvgRGBA(255,255,255,80))` + `nvgFill` (satır 264–268).
- **İmleç (caret)**: `nvgMoveTo`/`nvgLineTo` + turuncu `nvgRGBA(255,192,0,255)` ile `nvgStroke` (satır 274–279).

## Yardımcı fonksiyonlar
- `updateCursor` (`src\textbox.cpp:566`) — fare olayından imleç/seçim indeksi
- `cursorIndex2Position` (`:597`) — karakter indeksi → ekran x
- `position2CursorIndex` (`:608`) — ekran x → en yakın karakter indeksi

Ayrıca `preferredSize` (`:62`) widget genişliğini hesaplarken yine `nvgTextBounds` kullanır.

Not: `ext/nanovg` alt modülü bu klasörde bulunmadığı için `nvgText`, `nvgTextGlyphPositions` gibi fonksiyonların nanovg tarafındaki iç uygulamasını doğrulayamadım; yukarıdaki analiz yalnızca TextBox'ın kendi kodunu kapsıyor.