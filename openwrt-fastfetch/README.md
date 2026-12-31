# openwrt-fastfetch

## Releases

You can find the prebuilt IPKs [here](https://fantastic-packages.github.io/releases/).

## Build

Fastfetch 2.74.0 requires CMake 3.21 or newer and a C23-capable compiler. Use an OpenWrt SDK with GCC 13 or newer; the GCC 8.4 toolchain in OpenWrt 23.05.5 is too old.

The following example uses the x86_64 SDK. Replace the SDK archive with the one matching your target and build host.

```shell
# Extract the OpenWrt SDK archive
tar -xf <openwrt-sdk-archive>
cd openwrt-sdk-*/

# Update and install the SDK feeds
./scripts/feeds update -a
./scripts/feeds install -a

# Get the package
git clone --depth 1 --branch master --single-branch \
  https://github.com/muink/openwrt-fastfetch.git package/fastfetch

# Configure the target and select Utilities -> fastfetch
make menuconfig

# Build the package
make package/fastfetch/compile V=s BUILD_LOG=y -j"$(nproc)"
```
