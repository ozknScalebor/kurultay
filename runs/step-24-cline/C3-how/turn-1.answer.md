Kullanıcının sorusu: TextBox sınıfında metin nasıl çiziliyor ve hangi fonksiyonlar kullanılıyor. Önce ilgili dosyaları bulmam gerekiyor.

İlgili dosyaları buldum. Şimdi `textbox.cpp` ve `textbox.h` dosyalarını okuyarak metin çizim mantığını analiz edeceğim.

Kod incelemesi tamamlandı. Sorunuz bilgi amaçlı olduğu için herhangi bir dosya değişikliği yapmadım; aşağıda analiz sonucunu paylaşıyorum.

# TextBox Sınıfında Metin Çizimi

Metin çizimi tamamen `D:\a\_temp\run-work\nanogui\nanogui\src\textbox.cpp` içindeki **`TextBox::draw(NVGcontext* ctx)`** fonksiyonunda (84. satır) gerçekleşir. Çizimin tamamı **NanoVG** immediate-mode API'si (`nvg*` fonksiyonları, `ctx` parametresi) üzerinden yapılır; doğrudan OpenGL çağrısı yoktur.

## Çizim akışı (TextBox::draw içindeki sıra)

### 1. Arka plan ve çerçeve
- `Widget::draw(ctx)` — önce temel sınıf çizimi (ikon varsa onu çizer)
- `nvgBoxGradient` (×3) — `bg`, `fg1`, `fg2` diye üç degrade boya nesnesi hazırlanır
- `nvgBeginPath` → `nvgRoundedRect` → `nvgFillPaint` → `nvgFill` — duruma göre dolgu:
  - odaklı **ve** geçersiz format → kırmızımsı `fg2`, odaklı geçerli → `fg1`, spinnable basılıyken → `fg1`, aksi halde → `bg`
- `nvgBeginPath` → `nvgRoundedRect` → `nvgStrokeColor` → `nvgStroke` — kenarlık

### 2. Font ayarı
- `nvgFontSize(ctx, fontSize())`
- `nvgFontFace(ctx, "sans")` — ana metin için "sans" fontu

### 3. Birimler (sağ taraf)
- `mUnitsImage > 0` ise: `nvgImageSize` → `nvgImagePattern` → `nvgBeginPath` → `nvgRect` → `nvgFillPaint` → `nvgFill` ile resim çizilir
- `mUnits` doluysa: `nvgTextBounds` (genişlik ölçümü) → `nvgFillColor` → `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` → `nvgText` ile birim metni çizilir

### 4. Spin okları (`mSpinnable && !focused()` iken)
- `nvgFontFace(ctx, "icons")` — ikon fontuna geçilir
- `nvgFontSize(... * icon_scale())`
- `nvgFillColor` → `nvgTextAlign(NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE)` → `nvgText` — Theme'den gelen `mTextBoxUpIcon` / `mTextBoxDownIcon` kod noktaları (`utf8()` ile) çizilir
- Sonra `nvgFontSize` + `nvgFontFace(ctx, "sans")` ile font geri yüklenir

### 5. Hizalama ve renk
- `nvgTextAlign` — `mAlignment`'a göre `NVG_ALIGN_LEFT/CENTER/RIGHT | NVG_ALIGN_MIDDLE`; `drawPos` buna göre kaydırılır
- `nvgFontSize` + `nvgFillColor` — metin rengi: etkinse `mTheme->mTextColor`, değilse `mTheme->mDisabledTextColor`

### 6. Kırpma (clipping)
- `nvgSave` → `nvgIntersectScissor` — metin alanı dışına taşma engellenir; fonksiyon sonunda `nvgRestore`

### 7. Asıl metin çizimi — iki durum:

**a) `mCommitted == true` (düzenleme yok):**
```cpp
nvgText(ctx, drawPos.x(), drawPos.y(),
    mValue.empty() ? mPlaceholder.c_str() : mValue.c_str(), nullptr);
```
`mValue` boşsa `mPlaceholder` çizilir, doluysa değerin kendisi.

**b) `mCommitted == false` (düzenleme modu, imleç/seçim var):**
1. `nvgTextBounds` — metin sınırları ve satır yüksekliği (`lineh`) hesaplanır
2. `nvgTextGlyphPositions` — en fazla 1024 glif için karakter konumları (`NVGglyphPosition glyphs[]`) alınır
3. `updateCursor(...)` — fare tıklaması/sürüklemesinden imleç konumunu günceller
4. `cursorIndex2Position(...)` — imleç indeksini x koordinatına çevirir; `mTextOffset` kaydırması hesaplanır (imleç ekranda kalsın diye metin kaydırılır)
5. `nvgText(...)` — `mValueTemp` offset ile çizilir, sonra `nvgTextBounds` + `nvgTextGlyphPositions` ile konumlar yeniden hesaplanır
6. **Seçim vurgusu:** `nvgBeginPath` → `nvgFillColor(nvgRGBA(255,255,255,80))` → `nvgRect` → `nvgFill`
7. **İmleç (caret):** `nvgBeginPath` → `nvgMoveTo` → `nvgLineTo` → `nvgStrokeColor(nvgRGBA(255,192,0,255))` (sarı) → `nvgStrokeWidth(1.0f)` → `nvgStroke`

## Çizime yardımcı sınıf içi fonksiyonlar (`protected`, textbox.h 102–107. satır)

| Fonksiyon | Görevi |
|---|---|
| `updateCursor(ctx, lastx, glyphs, size)` | Fare basma/sürükleme durumuna göre `mCursorPos`/`mSelectionPos` günceller |
| `cursorIndex2Position(index, lastx, glyphs, size)` | Karakter indeksi → x koordinatı (imleç ve seçim çizimi için) |
| `position2CursorIndex(posx, lastx, glyphs, size)` | x koordinatı → en yakın karakter indeksi (tıklama için, tersi) |

## İlgili diğer nokta

- **`TextBox::preferredSize(NVGcontext*)`** (62. satır) çizim yapmaz ama metni ölçmek için `nvgTextBounds` ve `nvgImageSize` kullanarak widget'ın tercih edilen boyutunu hesaplar.

## Özet

Kısa cevap: metin, **`nvgFontFace("sans")` + `nvgFontSize` + `nvgTextAlign` + `nvgFillColor` ayarlandıktan sonra `nvgText` ile çizilir**; düzenleme modunda ek olarak `nvgTextGlyphPositions` ile glif konumları alınır, `nvgIntersectScissor` ile kırpılır ve imleç/seçim elle `nvgRect`/`nvgMoveTo`–`nvgLineTo` çizimleriyle render edilir.

**Not / doğrulanamayan kısım:** `ext/nanovg` (ve diğer alt modüller) bu klasörde bulunamadığı için `nvgText`, `nvgTextGlyphPositions` gibi NanoVG fonksiyonlarının **iç** uygulamalarını (glif rasterizasyonu, font yönetimi vb.) inceleyemedim. Yukarıdaki analiz, TextBox'ın bu fonksiyonları **nasıl çağırdığını** tam olarak kapsar; NanoVG'nin kendi içi dışarıdan bilinen API davranışına göre varsayılmıştır. Ayrıca alt modüller eksik olduğundan bu projeyi derleyip çizimi çalışır halde doğrulama da yapılamadı.