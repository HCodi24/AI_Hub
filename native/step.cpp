#include <cstdint>
#include <cstring>
#include <stdexcept>
#include "importer-step.hpp"

namespace {
// Little-endian stream, decoded in web/public/native-step.js. No JSON float arrays.
struct Output {
    std::vector<uint8_t> bytes;
    void append(const void* p, size_t n) {
        if (n > 256u * 1024 * 1024 - bytes.size()) throw std::length_error("STEP output");
        const auto* data = static_cast<const uint8_t*>(p);
        bytes.insert(bytes.end(), data, data + n);
    }
    void word(uint32_t n) { append(&n, sizeof(n)); }
    void text(const std::string& s) {
        word(static_cast<uint32_t>(s.size()));
        append(s.data(), s.size());
        while (bytes.size() % 4) bytes.push_back(0);
    }
    template<class T> void color(const T& item) {
        Color c;
        if (!item.GetColor(c)) { word(0); return; }
        word(1);
        const double rgb[] = {c.r, c.g, c.b};
        append(rgb, sizeof(rgb));
    }
    void node(const NodePtr& n, unsigned depth) {
        if (!n || depth > 128) throw std::length_error("STEP tree");
        text(n->GetName());
        if (n->IsMeshNode()) n->EnumerateMeshes([&](const Mesh& mesh) {
            word(1);
            text(mesh.GetName());
            color(mesh);
            mesh.EnumerateFaces([&](const Face& face) {
                word(1);
                color(face);
                const auto vector = [&](double x, double y, double z) {
                    const float xyz[] = {float(x), float(y), float(z)};
                    append(xyz, sizeof(xyz));
                };
                auto start = bytes.size();
                word(0); word(0); word(0);
                face.EnumerateVertices(vector);
                auto normals = bytes.size();
                face.EnumerateNormals(vector);
                auto triangles = bytes.size();
                face.EnumerateTriangles([&](int a, int b, int c) { word(a); word(b); word(c); });
                const uint32_t lengths[] = {uint32_t(normals - start - 12),
                    uint32_t(triangles - normals), uint32_t(bytes.size() - triangles)};
                std::memcpy(bytes.data() + start, lengths, sizeof(lengths));
            });
            word(0);
        });
        word(0);
        const auto children = n->GetChildren();
        word(static_cast<uint32_t>(children.size()));
        for (const auto& child : children) node(child, depth + 1);
    }
};
}

extern "C" bool mutis_step(const uint8_t* input, size_t len, void* context,
                           void (*send)(void*, const uint8_t*, size_t)) noexcept {
    try {
        const std::vector<uint8_t> source(input, input + len);
        ImportParams params;
        ImporterStep reader;
        if (reader.LoadFile(source, params) != Importer::Result::Success) return false;
        Output out;
        out.word(1);
        out.node(reader.GetRootNode(), 0);
        send(context, out.bytes.data(), out.bytes.size());
        return true;
    } catch (...) { return false; }
}
