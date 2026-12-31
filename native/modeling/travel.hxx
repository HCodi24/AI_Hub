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
