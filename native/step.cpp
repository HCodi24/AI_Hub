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

// Offline evaluation only. Both STEP files must already share a datum.
extern "C" bool mutis_step_delta(const char* a, size_t na, const char* b, size_t nb, double* out) noexcept {
    try {
        auto read = [](const char* data, size_t size) {
            std::istringstream input(std::string(data, size));
            STEPControl_Reader reader;
            if (reader.ReadStream("evaluation.step", input) != IFSelect_RetDone ||
                reader.TransferRoots() == 0) return TopoDS_Shape();
            return reader.OneShape();
        };
        auto reference = read(a, na), candidate = read(b, nb);
        auto volume = [](const TopoDS_Shape& s) {
            GProp_GProps props;
            BRepGProp::VolumeProperties(s,props,true);
            return std::abs(props.Mass());
        };
        if (reference.IsNull() || candidate.IsNull() ||
            !BRepCheck_Analyzer(reference).IsValid() || !BRepCheck_Analyzer(candidate).IsValid()) return false;
        BRepAlgoAPI_Common common(reference,candidate);
        if (!common.IsDone()) return false;
        double shared=volume(common.Shape());
        out[0]=volume(reference);
        out[1]=volume(candidate);
        if (!(out[0]>0 && out[1]>0 && shared<=std::min(out[0],out[1])+1e-5)) return false;
        out[2]=std::max(0.,out[0]-shared);
        out[3]=std::max(0.,out[1]-shared);
        return true;
    } catch (...) { return false; }
}

static bool meshPart(TopoDS_Shape& shape, const ImportParams& params) {
    double radius = HUGE_VAL;
    for (TopExp_Explorer it(shape, TopAbs_FACE); it.More(); it.Next()) {
        BRepAdaptor_Surface surface(TopoDS::Face(it.Current()));
        if (surface.GetType() == GeomAbs_Torus)
            radius = std::min(radius, surface.Torus().MinorRadius());
        else if (surface.GetType() == GeomAbs_Cylinder && surface.LastUParameter() - surface.FirstUParameter() < M_PI)
            radius = std::min(radius, surface.Cylinder().Radius());
    }
    if (!std::isfinite(radius)) return TriangulateShape(shape, params);

    // The chord tolerance must follow the fillet, even on a much larger part.
    Bnd_Box bounds;
    BRepBndLib::Add(shape, bounds, false);
    if (bounds.IsVoid()) return false;
    const auto extent = bounds.CornerMax().XYZ() - bounds.CornerMin().XYZ();
    const double usual = params.linearDeflectionType == ImportParams::LinearDeflectionType::AbsoluteValue
        ? params.linearDeflection : (extent.X() + extent.Y() + extent.Z()) / 3 * params.linearDeflection;
    IMeshTools_Parameters mesh;
    mesh.Deflection = std::max(Precision::Confusion(), std::min(usual, std::max(radius / 100, 0.005)));
    mesh.Angle = 0.28;
    mesh.AngleInterior = 0.45;
    // OCCT otherwise skips its interior error check on analytic surfaces such as tori.
    mesh.EnableControlSurfaceDeflectionAllSurfaces = true;
    return BRepMesh_IncrementalMesh(shape, mesh).IsDone();
}

bool meshCadShape(TopoDS_Shape& shape, const ImportParams& params) {
    // A small round on one solid must not refine every other part in the assembly.
    if (shape.ShapeType() != TopAbs_COMPOUND || TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SOLID).More())
        return meshPart(shape, params);
    for (TopExp_Explorer it(shape, TopAbs_SOLID); it.More(); it.Next()) {
        auto solid = it.Current();
        if (!meshPart(solid, params)) return false;
    }
    return true;
}

// All shapes and streams are scoped to the call. Rust copies both buffers synchronously.
static bool makePart(const double* p,size_t count,TopoDS_Shape& shape,BuildFailure& failure) {
        if (count < 8) return false;
        gp_Ax2 axes(gp_Pnt(p[4],p[5],p[6]), gp::DZ(), gp_Dir(cos(p[7]),sin(p[7]),0));
        switch (int(p[0])) {
            case -1: break;
            case 0: shape = BRepPrimAPI_MakeBox(axes,p[1],p[2],p[3]).Shape(); break;
            case 1: shape = BRepPrimAPI_MakeCylinder(axes,p[1],p[2]).Shape(); break;
            case 2: shape = BRepPrimAPI_MakeSphere(axes,p[1]).Shape(); break;
            case 3: shape = BRepPrimAPI_MakeCone(axes,p[1],0,p[2]).Shape(); break;
            default: return false;
        }
        if (!applyFeatures(shape,p+8,p+count,failure) || shape.IsNull()) return false;
        // applyFeatures checks after every step: a second pass doubles the time of a perforated part.
        if (p+8==p+count && !BRepCheck_Analyzer(shape).IsValid()) return failure.fail("INVALID_SOLID");
        return true;
}
#include <BRepExtrema_DistShapeShape.hxx>
static double commonVolume(const TopoDS_Shape& left, const TopoDS_Shape& right) {
    BRepAlgoAPI_Common common(left,right);
    if(!common.IsDone()) return -1;
    GProp_GProps props;
    BRepGProp::VolumeProperties(common.Shape(),props);
    return std::abs(props.Mass());
}
// Candidate seats for panels that tilt around X. Use trimmed planar faces,
// not the triangulation (a cylinder can also have long flat triangles).
extern "C" size_t mutis_panel_planes(const double* program, size_t size,
                                     double* out, size_t capacity) noexcept {
    try {
        TopoDS_Shape shape;
        BuildFailure failure;
        if (!makePart(program,size,shape,failure)) return 0;
        size_t count=0;
        for (TopExp_Explorer it(shape,TopAbs_FACE);it.More();it.Next()) {
            const auto& face=TopoDS::Face(it.Current());
            BRepAdaptor_Surface surface(face);
            if (surface.GetType()!=GeomAbs_Plane) continue;
            auto normal=surface.Plane().Axis().Direction();
            if (face.Orientation()==TopAbs_REVERSED) normal.Reverse();
            if (std::abs(normal.X())>1e-7 || std::abs(normal.Y())<0.5) continue;
            GProp_GProps props;
            BRepGProp::SurfaceProperties(face,props);
            if (props.Mass()<1e-6) continue;
            if (count==capacity) return 0;
            auto p=out+9*count++;
            Bnd_Box box;
            BRepBndLib::AddOptimal(face,box,false,false);
            box.Get(p[0],p[1],p[2],p[3],p[4],p[5]);
            p[6]=normal.Y(); p[7]=normal.Z(); p[8]=props.Mass();
        }
        return count;
    } catch (...) {return 0;}
}

// One build per component. Bounding boxes only rule out contact; they never prove it.
extern "C" bool mutis_contacts(const double* const* programs,const size_t* sizes,size_t n,
                               double* bounds,uint8_t* contacts,double* gaps,double* bores,
                               size_t capacity,size_t* count) noexcept {
    try {
        std::vector<TopoDS_Shape> shapes(n);
        std::vector<Bnd_Box> boxes(n);
        for(size_t i=0;i<n;++i){
            BuildFailure failure;
            if(!makePart(programs[i],sizes[i],shapes[i],failure)) return false;
            BRepBndLib::AddOptimal(shapes[i],boxes[i],false,false);
            auto b=bounds+6*i;
            boxes[i].Get(b[0],b[1],b[2],b[3],b[4],b[5]);
            for(size_t j=0;j<i;++j){
                if(boxes[i].Distance(boxes[j])>0.05 && gaps[i*n+j]<0) continue;
                BRepExtrema_DistShapeShape dist(shapes[i],shapes[j]);
                if(!dist.IsDone()) return false;
                gaps[i*n+j]=gaps[j*n+i]=dist.Value();
                if(dist.Value()>0.05 && !dist.InnerSolution()) continue;
                auto a=bounds+6*j;
                bool possible=true;
                for(int k=0;k<3;++k)
                    if(std::min(a[k+3],b[k+3])-std::max(a[k],b[k])<=1e-6) possible=false;
                const double volume=possible ? commonVolume(shapes[i],shapes[j]) : 0;
                if(!std::isfinite(volume) || volume<0) return false;
                contacts[i*n+j]=contacts[j*n+i]=volume>1e-6 ? 2 : 1;
            }
            if(capacity) for(TopExp_Explorer it(shapes[i],TopAbs_FACE);it.More() && *count<capacity;it.Next()){
                const auto& face=TopoDS::Face(it.Current());
                BRepAdaptor_Surface s(face);
                if(s.GetType()!=GeomAbs_Cylinder || face.Orientation()!=TopAbs_REVERSED) continue;
                auto c=s.Cylinder();
                if(std::abs(c.Axis().Direction().Z())<0.99999999 ||
                   s.LastUParameter()-s.FirstUParameter()<6.28318) continue;
                auto p=bores+6*(*count)++;
                p[0]=double(i); p[1]=c.Location().X(); p[2]=c.Location().Y(); p[3]=c.Radius();
                auto z1=s.Value(0,s.FirstVParameter()).Z(), z2=s.Value(0,s.LastVParameter()).Z();
                p[4]=std::min(z1,z2); p[5]=std::max(z1,z2);
            }
        }
        return true;
    } catch (...) {return false;}
}
extern "C" double mutis_overlap(const double* a,size_t na,const double* b,size_t nb) noexcept {
    try {
        TopoDS_Shape left,right;
        BuildFailure failure;
        if(!makePart(a,na,left,failure) || !makePart(b,nb,right,failure)) return -1;
        return commonVolume(left,right);
    } catch (...) {return -1;}
}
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
        GProp_GProps props;
        BRepGProp::VolumeProperties(shape,props);
        metrics[6] = props.Mass();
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
