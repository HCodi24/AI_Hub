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
static bool makePart(const double* p,size_t count,TopoDS_Shape& shape,BuildFailure& failure,
                     std::vector<FitCut>* cuts=nullptr,std::vector<StepSolid>* solids=nullptr) {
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
        if (!applyFeatures(shape,p+8,p+count,failure,cuts,solids) || shape.IsNull()) return false;
        // applyFeatures checks after every step: a second pass doubles the time of a perforated part.
        if (p+8==p+count && !BRepCheck_Analyzer(shape).IsValid()) return failure.fail("INVALID_SOLID");
        return true;
}
#include <BRepExtrema_DistShapeShape.hxx>
// Only independent circular profiles can be matched to a pin in a grouped cut.
static size_t boreCount(const TopoDS_Shape& profile) {
    size_t count=0;
    for(TopExp_Explorer f(profile,TopAbs_FACE);f.More();f.Next()){
        TopExp_Explorer e(f.Current(),TopAbs_EDGE);
        if(!e.More() || ++count>16) return 0;
        BRepAdaptor_Curve curve(TopoDS::Edge(e.Current()));
        if(curve.GetType()!=GeomAbs_Circle || !curve.IsClosed()) return 0;
        e.Next();
        if(e.More()) return 0;
    }
    return count;
}

// Replay only through the proposed cut. Reject split bodies, multiple walls,
// partial footprints and intersections with pre-existing internal voids.
extern "C" double mutis_cut_volume(const double* p,size_t count,size_t step,double minDepth) noexcept {
    try {
        TopoDS_Shape after;
        BuildFailure failure;
        std::vector<FitCut> cuts{FitCut{step}};
        if(!makePart(p,count,after,failure,&cuts) || cuts.empty()) return 0;
        const auto& cut=cuts.front();
        if(cut.stock.IsNull() || cut.profile.IsNull()) return 0;
        const size_t regions=cut.profile.ShapeType()==TopAbs_FACE ? 1 : boreCount(cut.profile);
        if(!regions) return 0;
        auto single=[](const TopoDS_Shape& shape){
            TopExp_Explorer it(shape,TopAbs_SOLID);
            if(!it.More()) return false;
            it.Next();
            return !it.More();
        };
        if(!single(cut.stock) || !single(after)) return 0;
        BRepAlgoAPI_Common common(cut.stock,cut.tool);
        if(!common.IsDone()) return 0;
        size_t pieces=0;
        for(TopExp_Explorer it(common.Shape(),TopAbs_SOLID);it.More();it.Next()) ++pieces;
        if(pieces!=regions) return 0;
        gp_Trsf local;
        local.SetTransformation(gp_Ax3(cut.axes));
        Bnd_Box box;
        BRepBndLib::AddOptimal(common.Shape().Moved(TopLoc_Location(local)),box,false,false);
        const double depth=box.CornerMax().Z()-box.CornerMin().Z();
        if(depth+1e-6<minDepth) return 0;
        GProp_GProps props;
        BRepGProp::SurfaceProperties(cut.profile,props);
        const double removed=volume(cut.stock)-volume(after);
        if(!(removed>1e-6) || std::abs(removed-depth*props.Mass())>removed*1e-6 ||
           std::abs(removed-volume(common.Shape()))>removed*1e-6) return 0;
        return removed;
    } catch(...) {return 0;}
}
// Locate a single entering tongue before subtracting the receiver. Work in the
// assembled cut frame, then return a translation in the original sketch frame.
extern "C" bool mutis_receiver(const double* p,size_t n,size_t step,const double* q,
                              size_t m,double depth,double gap,double* out) noexcept {
    try {
        TopoDS_Shape stock,insert;
        BuildFailure failure;
        std::vector<FitCut> cuts{FitCut{step}};
        auto& cut=cuts.front();
        cut.probe=true;
        if(!makePart(p,n,stock,failure,&cuts) || cut.stock.IsNull() ||
           cut.profile.ShapeType()!=TopAbs_FACE || !makePart(q,m,insert,failure)) return false;
        gp_Trsf local;
        local.SetTransformation(gp_Ax3(cut.axes));
        TopLoc_Location loc(local);
        auto body=cut.stock.Moved(loc), tongue=insert.Moved(loc);
        BRepAlgoAPI_Common common(body,tongue);
        if(!common.IsDone() || volume(common.Shape())<=1e-6) return false;
        TopExp_Explorer solids(common.Shape(),TopAbs_SOLID);
        if(!solids.More()) return false;
        solids.Next();
        if(solids.More()) return false;
        Bnd_Box box;
        BRepBndLib::AddOptimal(common.Shape(),box,false,false);
        const double lo=box.CornerMin().Z(), hi=box.CornerMax().Z();
        if(hi-lo+1e-6<depth) return false;
        GProp_GProps profile;
        BRepGProp::SurfaceProperties(cut.profile.Moved(loc),profile);
        if(profile.Mass()<=1e-6) return false;
        bool found=false;
        for(TopExp_Explorer it(body,TopAbs_FACE);it.More();it.Next()){
            const auto& face=TopoDS::Face(it.Current());
            BRepAdaptor_Surface surface(face);
            if(surface.GetType()!=GeomAbs_Plane) continue;
            auto plane=surface.Plane();
            double z=plane.Location().Z();
            double nz=plane.Axis().Direction().Z();
            if(face.Orientation()==TopAbs_REVERSED) nz=-nz;
            if(std::abs(nz)<0.99999999 || std::abs(z-(nz>0?hi:lo))>1e-5) continue;
            BRepAlgoAPI_Common entry(face,tongue);
            if(!entry.IsDone()) return false;
            GProp_GProps section;
            BRepGProp::SurfaceProperties(entry.Shape(),section);
            if(section.Mass()<=1e-6) continue;
            if(found || section.Mass()>profile.Mass()+1e-6) return false;
            auto center=section.CentreOfMass(), from=profile.CentreOfMass();
            gp_Trsf back;
            back.SetTransformation(gp_Ax3(cut.sketchAxes));
            gp_Vec shift(from,center);
            shift.Transform(back.Inverted());
            shift.Coord(out[0],out[1],out[2]);
            out[3]=(nz>0?-1.:1.)*(hi-lo+gap);
            out[4]=profile.Mass()*std::abs(out[3]);
            found=true;
        }
        return found;
    } catch(...) {return false;}
}
// Project a unique parallel pin into the actual sketch frame. A cylindrical
// bearing on the host is also usable when the mating pin is still being built.
extern "C" bool mutis_bore_center(const double* p,size_t n,size_t step,const double* q,
                                   size_t m,double radius,double gap,double* out) noexcept {
    try {
        TopoDS_Shape stock,insert;
        BuildFailure failure;
        std::vector<FitCut> cuts{FitCut{step}};
        auto& cut=cuts.front();
        cut.probe=true;
        if(!makePart(p,n,stock,failure,&cuts) || cut.stock.IsNull() ||
           !makePart(q,m,insert,failure)) return false;
        gp_Trsf local;
        local.SetTransformation(gp_Ax3(cut.axes));
        auto bounds=[](const TopoDS_Shape& s){
            Bnd_Box b;
            BRepBndLib::AddOptimal(s,b,false,false);
            return b;
        };
        const TopLoc_Location loc(local);
        auto tool=bounds(cut.tool.Moved(loc));
        auto uniqueAxis=[&](const TopoDS_Shape& shape,bool bearing)->int{
            struct Candidate { double x, y, r, span; };
            std::vector<Candidate> candidates;
            for(TopExp_Explorer it(shape,TopAbs_FACE);it.More();it.Next()){
                const auto& face=TopoDS::Face(it.Current());
                BRepAdaptor_Surface surface(face);
                if(surface.GetType()!=GeomAbs_Cylinder) continue;
                auto c=surface.Cylinder();
                if(std::abs(c.Axis().Direction().Z())<0.99999999) continue;
                if(bearing ? c.Radius()<=radius : c.Radius()+gap>radius+1e-6) continue;
                gp_Pnt pt; gp_Vec du, dv;
                surface.D1(0.5*(surface.FirstUParameter()+surface.LastUParameter()),
                           0.5*(surface.FirstVParameter()+surface.LastVParameter()),pt,du,dv);
                gp_Vec normal=du.Crossed(dv);
                if(face.Orientation()==TopAbs_REVERSED) normal.Reverse();
                auto a=c.Location();
                // Require an outer cylindrical surface (pin or boss), independent of prism orientation.
                if(normal.X()*(pt.X()-a.X())+normal.Y()*(pt.Y()-a.Y())<=0) continue;
                auto box=bounds(face);
                if(std::min(box.CornerMax().Z(),tool.CornerMax().Z())-
                   std::max(box.CornerMin().Z(),tool.CornerMin().Z())<1e-6) continue;
                const double span=std::abs(surface.LastUParameter()-surface.FirstUParameter());
                bool merged=false;
                for(auto& item:candidates){
                    if(std::hypot(item.x-a.X(),item.y-a.Y())<=1e-5 && std::abs(item.r-c.Radius())<=1e-5){
                        item.span+=span;
                        merged=true;
                        break;
                    }
                }
                if(!merged) candidates.push_back({a.X(),a.Y(),c.Radius(),span});
            }
            bool found=false;
            for(const auto& item:candidates){
                // Corner fillets span ~90 degrees; real pins and bearings wrap past 180 degrees.
                if(item.span<=M_PI+1e-5) continue;
                if(found && std::hypot(out[0]-item.x,out[1]-item.y)>1e-5) return -1;
                out[0]=item.x; out[1]=item.y; found=true;
                auto world=gp_Pnt(item.x,item.y,0).Transformed(local.Inverted());
                for(int k=0;k<3;k++){
                    out[2+k]=world.Coord(k+1);
                    out[5+k]=cut.axes.Direction().Coord(k+1);
                }
            }
            return found ? 1 : 0;
        };
        int hit=uniqueAxis(insert.Moved(loc),false);
        if(hit<0) return false;
        if(hit==0) hit=uniqueAxis(stock.Moved(loc),true);
        return hit>0;
    } catch(...) {return false;}
}
static double commonVolume(const TopoDS_Shape& left, const TopoDS_Shape& right, gp_Pnt* center=nullptr) {
    BRepAlgoAPI_Common common(left,right);
    if(!common.IsDone()) return -1;
    GProp_GProps props;
    BRepGProp::VolumeProperties(common.Shape(),props);
    if(center && std::abs(props.Mass())>1e-6) *center=props.CentreOfMass();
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

// Same layout as native_step::FitResult. Zero obstacle means no collision.
struct TravelHit {
    double angle, volume, point[3];
    uint32_t obstacle, status;
    uint32_t movingFace, obstacleFace;
    double axialShift[3];
    uint32_t movingStepMask, _pad;
    double endpointVolume;
};
struct FitResult {
    double pinRadius, boreRadius, offset, engagement, gap, dx, dy;
    double measuredDepth, coveredFraction;
    uint32_t reason, status;
    TravelHit forward, reverse;
    double missingArea, missingCenter[3];
    double regions[32][12];
    uint32_t edgeMask, regionCount;
};

// Allow up to 0.01 mm (capped at 0.5% of the target) for inclined-plane
// coordinate rounding when measuring nominal depths and clearances.
static double coordRounding(double target){
    return target>0 ? std::min(0.01,target*0.005) : 0.;
}

// Work in the final cut frame, including the host's assembly placement.
// Result 0 means unsupported, 1 verified and 2 a measured mismatch.
static uint8_t measureFit(const FitCut& cut,const TopoDS_Shape& host,const TopoDS_Shape& child,
                          int kind,double depth,double gap,double clearance,FitResult& result,gp_Ax1& axis,
                          const std::vector<FitCut>& childCuts,uint32_t vents) {
    if(cut.stock.IsNull() || cut.profile.IsNull()) return 0;
    if(cut.profile.ShapeType()!=TopAbs_FACE){
        if(kind<3 || kind>5 || boreCount(cut.profile)<2) return 0;
        TopExp_Explorer faces(cut.profile,TopAbs_FACE);
        uint8_t matched=0;
        FitResult selected{};
        gp_Ax1 selectedAxis;
        for(TopExp_Explorer tools(cut.tool,TopAbs_SOLID);tools.More();tools.Next()){
            if(!faces.More()) return 0;
            auto one=cut;
            one.profile=faces.Current();
            one.tool=tools.Current();
            faces.Next();
            auto candidate=result;
            gp_Ax1 candidateAxis;
            const auto status=measureFit(one,host,child,kind,depth,gap,clearance,candidate,candidateAxis,childCuts,vents);
            if(!status || candidate.pinRadius<=0) continue;
            if(matched) return 0;
            matched=status;
            selected=candidate;
            selectedAxis=candidateAxis;
        }
        if(!matched || faces.More()) return 0;
        result=selected;
        axis=selectedAxis;
        return matched;
    }
    gp_Trsf local;
    local.SetTransformation(gp_Ax3(cut.axes));
    const TopLoc_Location location(local);
    auto insert=child.Moved(location);
    auto body=host.Moved(location);
    auto removed=BRepAlgoAPI_Common(cut.stock,cut.tool).Shape().Moved(location);
    if(!TopExp_Explorer(removed,TopAbs_SOLID).More()) return 0;
    auto box=[](const TopoDS_Shape& s){
        Bnd_Box b;
        BRepBndLib::AddOptimal(s,b,false,false);
        return b;
    };
    const auto material=box(removed), part=box(insert);
    const double lo=material.CornerMin().Z(), hi=material.CornerMax().Z();
    const double a=part.CornerMin().Z(), b=part.CornerMax().Z();
    result.measuredDepth=hi-lo;
    if(hi-lo+1e-6+coordRounding(depth)<depth) {result.reason=1;return 2;}
    if(kind==1){ // A cover must fill the entire aperture just outside either rim.
        // A declared stand-off is measured at the aperture, even if the hinge touches elsewhere.
        if(gap>(clearance>0 ? clearance+1e-6+coordRounding(clearance) : 0.05)) {result.reason=2;return 2;}
        auto face=cut.profile.Moved(location);
        const double thickness=std::min(0.01,(b-a)*0.1);
        for(int side:{-1,1}){
            const double rim=side<0?lo:hi;
            gp_Trsf move;
            const double seat=clearance>0 ? clearance : gap;
            move.SetTranslation(gp_Vec(0,0,rim+side*(seat+1e-5)));
            auto slice=BRepPrimAPI_MakePrism(face.Moved(TopLoc_Location(move)),gp_Vec(0,0,side*thickness)).Shape();
            const double expected=volume(slice);
            if(expected<=0) return 0;
            auto missing=BRepAlgoAPI_Cut(slice,insert).Shape();
            // Only declared, enclosed removals count as vents. A notch reaching
            // the rim must still fail even when its cut is labelled as a vent.
            auto enclosed=[&](const TopoDS_Shape& region){
                for(TopExp_Explorer it(face,TopAbs_EDGE);it.More();it.Next()){
                    auto wall=BRepPrimAPI_MakePrism(it.Current().Moved(TopLoc_Location(move)),
                        gp_Vec(0,0,side*thickness)).Shape();
                    BRepExtrema_DistShapeShape dist(wall,region);
                    if(!dist.IsDone() || dist.Value()<=1e-6) return false;
                }
                return true;
            };
            if(vents && volume(missing)>1e-9){
                for(const auto& vent:childCuts){
                    if(!vent.step || vent.step>32 || !(vents & (1u<<(vent.step-1))) || vent.stock.IsNull()) continue;
                    auto removedVent=BRepAlgoAPI_Common(vent.stock,vent.tool).Shape().Moved(location);
                    auto regions=BRepAlgoAPI_Common(slice,removedVent).Shape();
                    for(TopExp_Explorer region(regions,TopAbs_SOLID);region.More();region.Next()){
                        const auto& inside=region.Current();
                        if(volume(inside)<=1e-9) continue;
                        if(enclosed(inside)) missing=BRepAlgoAPI_Cut(missing,inside).Shape();
                    }
                }
            }
            GProp_GProps props;
            BRepGProp::VolumeProperties(missing,props);
            const double uncovered=std::abs(props.Mass()),covered=expected-uncovered;
            if(!std::isfinite(covered)) return 0;
            if(result.missingArea==0 || covered/expected>result.coveredFraction){
                result.coveredFraction=covered/expected;
                result.missingArea=uncovered/thickness;
                auto c=props.CentreOfMass().Transformed(local.Inverted());
                c.Coord(result.missingCenter[0],result.missingCenter[1],result.missingCenter[2]);
                // Report bounds in the aperture plane. Only the display is capped.
                result.edgeMask=result.regionCount=0;
                for(TopExp_Explorer it(missing,TopAbs_SOLID);it.More();it.Next()){
                    const auto& region=it.Current();
                    const auto index=result.regionCount++;
                    if(index>=32) continue;
                    if(!enclosed(region)) result.edgeMask|=1u<<index;
                    auto bounds=box(region);
                    auto low=bounds.CornerMin(),high=bounds.CornerMax();
                    for(int k=0;k<4;++k){
                        gp_Pnt corner(k==1||k==2?high.X():low.X(),k>=2?high.Y():low.Y(),
                                      (low.Z()+high.Z())*0.5);
                        auto xyz=result.regions[index]+3*k;
                        corner.Transformed(local.Inverted()).Coord(xyz[0],xyz[1],xyz[2]);
                    }
                }
            }
            if(covered>=expected*(1-1e-5)){
                auto passage=BRepPrimAPI_MakePrism(face,gp_Vec(0,0,hi-lo)).Shape();
                move.SetTranslation(gp_Vec(0,0,lo));
                double blocked=commonVolume(passage.Moved(TopLoc_Location(move)),body);
                if(blocked>1e-6) result.reason=4;
                return blocked<0?0:blocked<=1e-6?1:2;
            }
        }
        result.reason=3;
        return 2;
    }
    if(kind==2){ // The insert must enter this cut, not a neighbouring empty space.
        auto engaged=BRepAlgoAPI_Common(removed,insert).Shape();
        if(!TopExp_Explorer(engaged,TopAbs_SOLID).More()) {result.reason=5;return 2;}
        auto e=box(engaged);
        result.measuredDepth=e.CornerMax().Z()-e.CornerMin().Z();
        if(clearance>0){
            double localGap=-1;
            for(TopExp_Explorer it(engaged,TopAbs_SOLID);it.More();it.Next()){
                BRepExtrema_DistShapeShape dist(it.Current(),body);
                if(!dist.IsDone()) return 0;
                if(localGap<0 || dist.Value()<localGap) localGap=dist.Value();
            }
            if(localGap<0 || !std::isfinite(localGap)) return 0;
            result.gap=localGap;
            if(localGap+1e-6+coordRounding(clearance)<clearance){result.reason=6;return 2;}
        }
        if(result.measuredDepth+1e-6+coordRounding(depth)<depth){result.reason=1;return 2;}
        return 1;
    }
    // Match the actual bore to the selected tool, then measure a full cylindrical pin.
    const auto tool=box(cut.tool.Moved(location));
    const double x=(tool.CornerMin().X()+tool.CornerMax().X())/2;
    const double y=(tool.CornerMin().Y()+tool.CornerMax().Y())/2;
    const double radius=tool.CornerMax().X()-x;
    bool bore=false;
    for(TopExp_Explorer it(body,TopAbs_FACE);it.More();it.Next()){
        const auto& f=TopoDS::Face(it.Current());
        BRepAdaptor_Surface s(f);
        if(s.GetType()!=GeomAbs_Cylinder) continue;
        auto c=s.Cylinder();
        auto p=c.Location();
        auto wall=box(f);
        if(std::abs(c.Axis().Direction().Z())>0.99999999 && std::hypot(p.X()-x,p.Y()-y)<1e-5 &&
           std::abs(c.Radius()-radius)<1e-5 && s.LastUParameter()-s.FirstUParameter()>6.28318 &&
           std::min(wall.CornerMax().Z(),hi)-std::max(wall.CornerMin().Z(),lo)+1e-6+coordRounding(depth)>=depth) bore=true;
    }
    if(!bore) return 0;
    // Face orientation depends on the direction of extrusion. Check the void itself.
    const double filled=commonVolume(removed,body);
    if(filled<0) return 0;
    if(filled>1e-6) return 2;
    // A fused leaf can trim the pin outside the bearing. Verify the material
    // inside the bearing, independent of the volume and contacts of the leaf.
    result.boreRadius=radius;
    for(TopExp_Explorer it(insert,TopAbs_FACE);it.More();it.Next()){
        const auto& face=TopoDS::Face(it.Current());
        BRepAdaptor_Surface s(face);
        if(s.GetType()!=GeomAbs_Cylinder) continue;
        auto c=s.Cylinder();
        auto p=c.Location();
        if(std::abs(c.Axis().Direction().Z())<0.99999999) continue;
        auto wall=box(face);
        double bottom=std::max(lo,wall.CornerMin().Z()), top=std::min(hi,wall.CornerMax().Z());
        double offset=std::hypot(p.X()-x,p.Y()-y), r=c.Radius();
        if(top-bottom<1e-6 || offset>=radius || (result.pinRadius>0 && offset>result.offset+1e-6)) continue;
        gp_Ax2 pin(gp_Pnt(p.X(),p.Y(),bottom),gp::DZ());
        auto core=BRepPrimAPI_MakeCylinder(pin,r,top-bottom).Shape();
        double occupied=commonVolume(core,insert);
        if(occupied<0) return 0;
        if(occupied<volume(core)*(1-1e-6)) continue;
        if(result.pinRadius>0 && std::abs(offset-result.offset)<1e-6 &&
           top-bottom<=result.engagement) continue;
        result.pinRadius=r;
        result.offset=offset;
        result.dx=p.X()-x;
        result.dy=p.Y()-y;
        result.engagement=top-bottom;
        axis=pin.Axis().Transformed(local.Inverted());
    }
    if(result.pinRadius==0) return 0;
    const double radialMargin=radius-result.pinRadius;
    // Allow up to 2 microns (and <=1% of clearance) of inclined-plane coordinate
    // rounding only when nominal radial clearance already meets the requirement.
    const double roundingAllowance=
        radialMargin+1e-6>=clearance ? std::min(0.002,clearance*0.01) : 0.;
    if(result.offset>0.05 || radialMargin-result.offset+1e-6+roundingAllowance<clearance ||
       result.engagement+1e-6+coordRounding(depth)<depth || (kind==3 && result.engagement+0.05<hi-lo)) return 2;
    return 1;
}

// Signed travel about the sketch normal. Include the endpoint and limit
// expensive booleans per request. Exhaustion must never count as a pass.
static uint32_t checkTravel(size_t i,const gp_Ax1& axis,double degrees,
                            const std::vector<TopoDS_Shape>& shapes,const std::vector<Bnd_Box>& boxes,
                            TravelHit& result,size_t& budget,FitResult* slider=nullptr,
                            size_t host=0,double clearance=0,
                            const std::vector<StepSolid>* movingSolids=nullptr){
    const bool linear=slider!=nullptr;
    const int steps=int(std::ceil(std::abs(degrees)/(linear?0.5:5.)));
    for(int k=1;k<=steps;k++){
        double angle=degrees*k/steps;
        gp_Trsf turn;
        if(linear) turn.SetTranslation(gp_Vec(axis.Direction())*angle);
        else turn.SetRotation(axis,angle*3.141592653589793/180.);
        auto moved=shapes[i].Moved(TopLoc_Location(turn));
        auto b=boxes[i].Transformed(turn);
        for(size_t j=0;j<shapes.size();j++){
            if(i==j || b.IsOut(boxes[j])) continue;
            if(!budget) return 0;
            --budget;
            BRepAlgoAPI_Common common(moved,shapes[j]);
            if(!common.IsDone()) return 0;
            GProp_GProps props;
            BRepGProp::VolumeProperties(common.Shape(),props);
            double overlap=std::abs(props.Mass());
            if(!std::isfinite(overlap) || overlap<0) return 0;
            if(overlap>1e-6){
                result.obstacle=uint32_t(j+1);
                result.angle=angle;
                result.volume=overlap;
                props.CentreOfMass().Coord(result.point[0],result.point[1],result.point[2]);
                // Report a contributing face on each original solid, in OCCT traversal order.
                TopTools_IndexedMapOfShape faces;
                TopExp::MapShapes(common.Shape(),TopAbs_FACE,faces);
                auto contributor=[&](const TopoDS_Shape& source)->uint32_t{
                    uint32_t id=0;
                    for(TopExp_Explorer it(source,TopAbs_FACE);it.More();it.Next()){
                        ++id;
                        if(faces.Contains(it.Current())) return id;
                        for(const auto& piece:common.Modified(it.Current()))
                            if(faces.Contains(piece)) return id;
                    }
                    return 0;
                };
                result.movingFace=contributor(moved);
                result.obstacleFace=contributor(shapes[j]);
                if(linear) return 2;
                auto markSteps=[&](const TopoDS_Shape& hitShape,const gp_Trsf& tr){
                    if(!movingSolids) return;
                    Bnd_Box hitBox;
                    BRepBndLib::AddOptimal(hitShape,hitBox,false,false);
                    for(const auto& s:*movingSolids){
                        if(!s.step || s.step>32) continue;
                        const uint32_t bit=1u<<(s.step-1);
                        if(result.movingStepMask & bit) continue;
                        auto movedTool=s.tool.Moved(TopLoc_Location(tr));
                        Bnd_Box toolBox;
                        BRepBndLib::AddOptimal(movedTool,toolBox,false,false);
                        if(toolBox.IsOut(hitBox)) continue;
                        if(commonVolume(movedTool,hitShape)>1e-6) result.movingStepMask|=bit;
                    }
                };
                markSteps(common.Shape(),turn);
                if(movingSolids && std::abs(angle-degrees)>1e-6 && budget){
                    --budget;
                    gp_Trsf endTurn;
                    endTurn.SetRotation(axis,degrees*3.141592653589793/180.);
                    auto endMoved=shapes[i].Moved(TopLoc_Location(endTurn));
                    auto endBox=boxes[i].Transformed(endTurn);
                    if(!endBox.IsOut(boxes[j])){
                        BRepAlgoAPI_Common endCommon(endMoved,shapes[j]);
                        if(endCommon.IsDone()){
                            GProp_GProps ep;
                            BRepGProp::VolumeProperties(endCommon.Shape(),ep);
                            double endVol=std::abs(ep.Mass());
                            if(std::isfinite(endVol) && endVol>1e-6){
                                result.endpointVolume=endVol;
                                markSteps(endCommon.Shape(),endTurn);
                            }
                        }
                    }
                }
                gp_Trsf local;
                local.SetTransformation(gp_Ax3(axis.Location(),axis.Direction()));
                Bnd_Box region;
                BRepBndLib::AddOptimal(common.Shape().Moved(TopLoc_Location(local)),region,false,false);
                double travel=region.CornerMax().Z()-region.CornerMin().Z()+0.01;
                for(int d=0;d<3;d++) result.axialShift[d]=axis.Direction().Coord(d+1)*travel;
                return 2;
            }
        }
        if(linear && clearance>0){
            if(!budget) return 0;
            --budget;
            BRepExtrema_DistShapeShape dist(moved,shapes[host]);
            if(!dist.IsDone()) return 0;
            if(dist.Value()+1e-6+coordRounding(clearance)<clearance){
                slider->reason=6;
                slider->gap=dist.Value();
                result.angle=angle;
                return 2;
            }
        }
    }
    return 1;
}

// One build per component. Bounding boxes only rule out contact; they never prove it.
extern "C" bool mutis_contacts(const double* const* programs,const size_t* sizes,size_t n,
                               double* bounds,uint8_t* contacts,double* gaps,const double* fits,
                               size_t count,FitResult* results) noexcept {
    try {
        std::vector<TopoDS_Shape> shapes(n);
        std::vector<Bnd_Box> boxes(n);
        size_t budget=512;
        std::vector<gp_Ax1> axes(count);
        std::vector<std::vector<size_t>> hinges(n);
        std::vector<std::vector<FitCut>> cuts(n);
        std::vector<std::vector<StepSolid>> stepSolids(n);
        for(size_t k=0;k<count;k++){
            auto f=fits+7*k;
            if(f[3]==5) hinges.at(size_t(f[0])).push_back(k);
            if(f[3]==1) for(size_t bit=0;bit<32;bit++)
                if(uint32_t(f[6]) & (1u<<bit)) cuts.at(size_t(f[0])).push_back(FitCut{bit+1});
            if(f[2]>0) cuts.at(size_t(f[1])).push_back(FitCut{size_t(f[2])});
        }
        for(size_t i=0;i<n;++i){
            BuildFailure failure;
            if(!makePart(programs[i],sizes[i],shapes[i],failure,&cuts[i],
                         hinges[i].empty()?nullptr:&stepSolids[i])) return false;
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
        }
        for(size_t k=0;k<count;k++){
            auto f=fits+7*k;
            size_t i=size_t(f[0]),j=size_t(f[1]);
            double gap=gaps[i*n+j];
            results[k].gap=gap;
            const bool slide=f[3]>=6 && f[3]<=8;
            if((f[3]==1 || slide) && gap+1e-6+coordRounding(f[5])<f[5]) {results[k].reason=6;results[k].status=2;continue;}
            if(f[3]==0){results[k].reason=2;results[k].status=gap<=0.05?1:2;continue;}
            for(const auto& cut:cuts[j]) if(cut.step==size_t(f[2])){
                auto& result=results[k];
                try {
                    result.status=measureFit(cut,shapes[j],shapes[i],slide?2:int(f[3]),f[4],gap,f[5],result,axes[k],
                        cuts[i],f[3]==1?uint32_t(f[6]):0);
                    if(slide && result.status==1){
                        gp_Ax1 path(gp::Origin(),f[3]==6?gp::DX():f[3]==7?gp::DY():gp::DZ());
                        result.forward.status=checkTravel(i,path,f[6],shapes,boxes,result.forward,budget,&result,j,f[5]);
                        result.status=result.forward.status;
                    }
                } catch(...) {result.status=0;}
                break;
            }
        }
        // A rigid leaf has one axis. Opposite sketch normals reverse the sign of travel.
        for(size_t i=0;i<n;i++){
            const auto& group=hinges[i];
            if(group.empty() || std::any_of(group.begin(),group.end(),[&](size_t k){return results[k].status!=1;})) continue;
            size_t first=group.front();
            const auto& axis=axes[first];
            const double degrees=fits[7*first+6];
            bool aligned=true;
            for(auto k:group){
                double dot=axis.Direction().Dot(axes[k].Direction());
                gp_Vec delta(axis.Location(),axes[k].Location());
                if(std::abs(dot)<0.99999999 || delta.Crossed(gp_Vec(axis.Direction())).Magnitude()>0.05 ||
                   std::abs(degrees-(dot<0?-1:1)*fits[7*k+6])>1e-6) aligned=false;
            }
            if(!aligned){
                for(auto k:group){results[k].reason=7;results[k].status=2;}
                continue;
            }
            TravelHit forward{},reverse{};
            try {
                forward.status=checkTravel(i,axis,degrees,shapes,boxes,forward,budget,nullptr,0,0,&stepSolids[i]);
                if(forward.status) reverse.status=checkTravel(i,axis,-degrees,shapes,boxes,reverse,budget);
            } catch(...) { /* Unmeasured travel remains unknown. */ }
            for(auto k:group){
                auto& r=results[k];
                r.status=forward.status;
                r.forward=forward;
                r.reverse=reverse;
                if(axis.Direction().Dot(axes[k].Direction())<0){
                    r.forward.angle*=-1;
                    r.reverse.angle*=-1;
                }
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
