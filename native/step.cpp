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
    void writeFace(const Face& face) {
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
    }
    void node(const NodePtr& n, unsigned depth) {
        if (!n || depth > 128) throw std::length_error("STEP tree");
        text(n->GetName());
        if (n->IsMeshNode()) n->EnumerateMeshes([&](const Mesh& mesh) {
            word(1);
            text(mesh.GetName());
            color(mesh);
            mesh.EnumerateFaces([&](const Face& face) { writeFace(face); });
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
#include "importer-utils.hpp"
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepBndLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepGProp.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <GProp_GProps.hxx>
#include <STEPControl_Writer.hxx>
#include <STEPControl_Reader.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <sstream>
#include <gp_Quaternion.hxx>
#include "modeling/features.hxx"

#include "modeling/mesh.hxx"
#include "modeling/receiver.hxx"
#include "modeling/fit.hxx"
#include "modeling/travel.hxx"
#include "modeling/contacts.hxx"

// Null on success. Only static diagnostic codes cross the ABI, never exception text.
extern "C" const char* mutis_primitive(const double* p, size_t count, double* metrics, FailureLocation* location, void* ctx,
    void (*send)(void*, const char*, size_t, const uint8_t*, size_t)) noexcept {
    BuildFailure failure;
    try {
        TopoDS_Shape shape;
        if(!makePart(p,count,shape,failure)) {
            *location=failure;
            return failure.code;
        }
        Bnd_Box bounds;
        BRepBndLib::AddOptimal(shape,bounds,false,false);
        bounds.Get(metrics[0],metrics[1],metrics[2],metrics[3],metrics[4],metrics[5]);
        for(int i=0;i<3;++i)
            if(!std::isfinite(metrics[i]) || !std::isfinite(metrics[i+3]) || metrics[i+3]<=metrics[i])
                return "INVALID_SOLID";
        TopTools_IndexedMapOfShape solids;
        TopExp::MapShapes(shape,TopAbs_SOLID,solids);
        metrics[7]=solids.Extent();
        metrics[6]=0;
        for(int i=1;i<=solids.Extent();++i) {
            GProp_GProps props;
            BRepGProp::VolumeProperties(solids(i),props);
            if(!(props.Mass()>0) || !std::isfinite(props.Mass())) return "INVALID_SOLID";
            metrics[6]+=props.Mass();
        }
        if (!(metrics[6]>0) || !std::isfinite(metrics[6])) return "INVALID_SOLID";
        STEPControl_Writer writer;
        std::ostringstream stream;
        if (writer.Transfer(shape,STEPControl_AsIs) != IFSelect_RetDone ||
            writer.WriteStream(stream) != IFSelect_RetDone) return "STEP_EXPORT_FAILED";
        if (!meshCadShape(shape, ImportParams{})) return "MESH_FAILED";
        Output out;
        out.word(1); out.text("MutiS"); out.word(1); out.text("Solid"); out.word(0);
        for (TopExp_Explorer it(shape,TopAbs_FACE); it.More(); it.Next())
            out.writeFace(OcctFace(TopoDS::Face(it.Current())));
        out.word(0); out.word(0); out.word(0);
        const auto step = stream.str();
        send(ctx,step.data(),step.size(),out.bytes.data(),out.bytes.size());
        return nullptr;
    } catch (const ProfileError& error) {
        failure.code=error.code;
    } catch (...) { /* Preserve the active step, even for unclassified OCCT failures. */ }
    *location=failure;
    return failure.code;
}
