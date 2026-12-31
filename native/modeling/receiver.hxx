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
