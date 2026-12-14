Analyze aracı bu dosyaları desteklemiyor; dosyaları doğrudan okuyayım.

`TextBox` sınıfında tüm metin çizimi **NanoVG** üzerinden yapılır; kod `src\textbox.cpp` içindeki `TextBox::draw(NVGcontext* ctx)` metodunda toplanmıştır (`include\nanogui\textbox.h` ise sadece arayüzü tanımlar). NanoVG'nin `nvg*` fonksiyonları asıl çizimi yapar; NanoVG altında font atlası (stb_truetype) ile glifleri rasterize eder.

## Çizimde kullanılan NanoVG fonksiyonları

| Fonksiyon | Görevi |
|---|---|
| `nvgFontSize(ctx, fontSize())` | Yazı puntosunu ayarlar (varsayılan `mTheme->mTextBoxFontSize`) |
| `nvgFontFace(ctx, "sans")` | "sans" fontunu seçer |
| `nvgFontFace(ctx, "icons")` | Spin okları için ikon fontunu seçer |
| `nvgTextAlign(ctx, ...)` | `NVG_ALIGN_LEFT/RIGHT/CENTER \| NVG_ALIGN_MIDDLE` ile hizalama |
| `nvgFillColor(ctx, ...)` | Metin rengi: aktifken `mTheme->mTextColor`, değilken `mTheme->mDisabledTextColor` |
| `nvgText(ctx, x, y, str, nullptr)` | **Metni asıl çizen çağrı** |
| `nvgTextBounds(ctx, ...)` | Metnin genişliğini/yüksekliğini ölçer (`preferredSize`, satır yüksekliği, otomatik kaydırma için) |
| `nvgTextGlyphPositions(ctx, ...)` | Her glifin x konumunu verir (imleç konumu/seçim hesabı) |
| `nvgSave` / `nvgRestore` + `nvgIntersectScissor` | Metnin kutu içine kırpılması (clip) |
| `nvgImageSize` + `nvgImagePattern` / `nvgFillPaint` / `nvgFill` | `mUnitsImage` varsa birim görselini çizer |

## `draw()` içindeki akış

1. **Arka plan**: metinden önce kutu `nvgBoxGradient` + `nvgRoundedRect` + `nvgFill` + `nvgStroke` ile çizilir (geçersiz formatta kırmızı `fg2`, düzenlenebilir+odaklıyken `fg1`, aksi halde `bg` dolgusu).

2. **Font hazırlığı**: `nvgFontSize` + `nvgFontFace(ctx, "sans")`; çizim y'si `mPos.y() + mSize.y() * 0.5f + 1` (dikeyde ortalı).

3. **Birim (units)**: metin varsa `nvgTextBounds` ile genişliği ölçülür, `NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE` ile sağa yaslanıp `nvgText` ile çizilir; görsel varsa yukarıdaki görsel fonksiyonları kullanılır.

4. **Spin okları** (`mSpinnable && !focused()`): `"icons"` fontuna geçilir, `utf8(mTheme->mTextBoxUpIcon / mTextBoxDownIcon)` glifleri `nvgText` ile çizilir, sonra `"sans"` fontuna dönülür.

5. **Hizalama**: `mAlignment`'a göre (`Left`/`Right`/`Center`) `nvgTextAlign` ayarlanır.

6. **Kırpma**: `nvgSave` + `nvgIntersectScissor` ile görünen alan sınırlanır; `drawPos.x() += mTextOffset` ile yatay kaydırma uygulanır.

7. **Metnin kendisi** iki durumda çizilir:
   - **`mCommitted == true`** (düzenleme yok): tek bir `nvgText` çağrısı — değer boşsa `mPlaceholder`, doluysa `mValue` çizilir.
   - **`mCommitted == false`** (düzenleme modunda, `mValueTemp`):
     - `nvgTextBounds` → satır yüksekliği (`lineh`)
     - `nvgTextGlyphPositions` (max 1024 glif) → imleç konumları; `updateCursor(...)`, `cursorIndex2Position(...)`, `position2CursorIndex(...)` yardımcılarıyla imleç/seçim indeksleri ↔ ekran x koordinatları arasında geçiş yapılır
     - Otomatik kaydırma: `mTextOffset`, imlecin clip alanı dışına çıkmasını önleyecek şekilde güncellenir
     - Metin `nvgText(ctx, ..., mValueTemp.c_str(), nullptr)` ile çizilir
     - **Seçim**: `nvgRect` + `nvgFillColor(nvgRGBA(255,255,255,80))` + `nvgFill` ile yarı saydam dikdörtgen
     - **İmleç**: `nvgMoveTo` / `nvgLineTo` + `nvgStrokeColor(nvgRGBA(255,192,0,255))` + `nvgStroke` ile turuncu dikey çizgi

8. `nvgRestore(ctx)` ile clip temizlenir.

## İlgili yardımcı metodlar (aynı dosyada)

- `updateCursor(NVGcontext*, float lastx, const NVGglyphPosition*, int)` — fare tıklama/sürüklemeden imleç konumunu hesaplar (ctx parametresini kullanmaz)
- `cursorIndex2Position(...)` — glif indeksinden x koordinatı
- `position2CursorIndex(...)` — x koordinatından en yakın glif indeksi

Ayrıca `preferredSize()` metni ölçmek için `nvgTextBounds` (ve `nvgImageSize`) kullanır; widget'ın ideal boyutu buna göre belirlenir.

Not: Kurultay notundaki eksik submodule'ler (ext/nanovg, ext/glfw, ext/eigen, ext/pybind11) bu soruyu etkilemedi — `TextBox::draw` kaynak kodu bu depoda eksiksiz duruyor. Yalnızca NanoVG'nin *iç* işleyişi (glif rasterizasyonu, "sans" ve "icons" fontlarının `Screen` tarafından nasıl yüklendiği) submodule kodu olmadığından bu cevapta doğrulanamadı.