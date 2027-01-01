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
            // A hollow cover can seal the rim without filling the centre of
            // this slice. Only discount pockets isolated from the exterior.
            const double missingVolume=volume(missing);
            if(missingVolume>expected*1e-5 && missingVolume<expected*(1-1e-5) && enclosed(missing)){
                const double z=rim+side*(seat+1e-5);
                const auto low=part.CornerMin(),high=part.CornerMax();
                const double outer=side>0?b+1:a-1;
                if(side*(outer-z)>thickness){
                    auto space=BRepPrimAPI_MakeBox(
                        gp_Pnt(low.X()-1,low.Y()-1,std::min(z,outer)),
                        gp_Pnt(high.X()+1,high.Y()+1,std::max(z,outer))).Shape();
                    BRepAlgoAPI_Cut air(space,insert);
                    if(!air.IsDone() || air.HasErrors()) return 0;
                    for(TopExp_Explorer it(air.Shape(),TopAbs_SOLID);it.More();it.Next()){
                        const auto& pocket=it.Current();
                        auto ext=box(pocket);
                        if(ext.CornerMin().X()<low.X()-0.5 || ext.CornerMax().X()>high.X()+0.5 ||
                           ext.CornerMin().Y()<low.Y()-0.5 || ext.CornerMax().Y()>high.Y()+0.5 ||
                           (side>0?ext.CornerMax().Z()>b+0.5:ext.CornerMin().Z()<a-0.5)) continue;
                        BRepAlgoAPI_Cut remaining(missing,pocket);
                        if(!remaining.IsDone() || remaining.HasErrors()) return 0;
                        missing=remaining.Shape();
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
