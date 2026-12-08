## Sorun

Asenkron (non-blocking) JSON parser'da, `{"a":}` ve `{"a":1,}` girdisi tek parçada verildiğinde hata verirken, besleme `:` veya `,` karakterinden hemen sonra bitip `}` bir sonraki parçada gelince (ya da araya boşluk/yorum girince) nesne sorunsuz kapatılıyordu.

Kök neden: suspend/resume state'leri belirsizdi. `:` sonrası değer beklerken parser `MINOR_VALUE_LEADING_WS`'e düşüyordu; bu state resume olduğunda `_startValue` çağrılıyor ve `'}'` orada koşulsuz `_closeObjectScope()` ile kabul