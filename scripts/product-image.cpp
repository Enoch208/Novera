// Build with c++ -std=c++17 scripts/product-image.cpp $(pkg-config --cflags --libs libpng libwebp) -o /tmp/product-image
// Run /tmp/product-image input.png output.webp [maximum-width]
#include <png.h>
#include <webp/encode.h>
#include <charconv>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <memory>
#include <string_view>
#include <vector>

int main(int argc, char** argv) {
  if (argc != 3 && argc != 4) {
    std::cerr << "Usage: product-image input.png output.webp [maximum-width]\n";
    return 2;
  }
  int limit = 1000;
  if (argc == 4) {
    const std::string_view value(argv[3]);
    const auto end = value.data() + value.size();
    const auto result = std::from_chars(value.data(), end, limit);
    if (result.ec != std::errc{} || result.ptr != end || limit < 1 || limit > WEBP_MAX_DIMENSION)
      return 2;
  }
  png_image src{};
  src.version = PNG_IMAGE_VERSION;
  const std::unique_ptr<png_image, decltype(&png_image_free)> cleanup(&src, png_image_free);
  if (!png_image_begin_read_from_file(&src, argv[1]) ||
      src.width > WEBP_MAX_DIMENSION || src.height > WEBP_MAX_DIMENSION ||
      uint64_t(src.width) * src.height > 16777216) {
    std::cerr << "Expected a PNG with at most 16 megapixels.\n";
    return 1;
  }
  src.format = PNG_FORMAT_RGBA;
  std::vector<uint8_t> rgba(PNG_IMAGE_SIZE(src));
  if (!png_image_finish_read(&src, nullptr, rgba.data(), 0, nullptr)) return 1;
  WebPPicture picture{};
  if (!WebPPictureInit(&picture)) return 1;
  const std::unique_ptr<WebPPicture, decltype(&WebPPictureFree)> release(&picture, WebPPictureFree);
  picture.use_argb = 1;
  picture.width = int(src.width);
  picture.height = int(src.height);
  if (!WebPPictureImportRGBA(&picture, rgba.data(), picture.width * 4) ||
      (picture.width > limit && !WebPPictureRescale(&picture, limit, 0))) return 1;
  WebPConfig config{};
  if (!WebPConfigInit(&config)) return 1;
  config.quality = 90;
  config.method = 6;
  WebPMemoryWriter writer;
  WebPMemoryWriterInit(&writer);
  const std::unique_ptr<WebPMemoryWriter, decltype(&WebPMemoryWriterClear)> reset(&writer, WebPMemoryWriterClear);
  picture.writer = WebPMemoryWrite;
  picture.custom_ptr = &writer;
  if (!WebPEncode(&config, &picture)) return 1;
  std::ofstream out(argv[2], std::ios::binary);
  out.write(reinterpret_cast<const char*>(writer.mem), writer.size);
  out.close();
  if (!out) return 1;
  std::cout << picture.width << "x" << picture.height << " WebP, " << writer.size << " bytes\n";
}
