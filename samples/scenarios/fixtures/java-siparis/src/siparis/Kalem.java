package siparis;

/** One line of an order: a product, how many, and the discount of the line in percent (0–100). */
public final class Kalem {
    private final Urun urun;
    private final int adet;
    private final int indirimYuzde;

    public Kalem(Urun urun, int adet, int indirimYuzde) {
        if (adet <= 0) throw new IllegalArgumentException("quantity must be positive");
        if (indirimYuzde < 0 || indirimYuzde > 100) throw new IllegalArgumentException("discount must be 0-100");
        this.urun = urun;
        this.adet = adet;
        this.indirimYuzde = indirimYuzde;
    }

    public Urun urun() { return urun; }

    public int adet() { return adet; }

    public int indirimYuzde() { return indirimYuzde; }

    /** The amount of the line after its discount, in lira. */
    public double tutar() {
        double brut = urun.birimFiyat() * adet;
        return brut * (1 - indirimYuzde / 100);
    }
}
