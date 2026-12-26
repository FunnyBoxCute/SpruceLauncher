import java.io.File;

public final class SpruceOptiFineInstaller {
    public static void main(String[] args) throws Exception {
        if (args.length < 1) throw new IllegalArgumentException("missing game dir");
        optifine.Installer.doInstall(new File(args[0]));
    }
}
